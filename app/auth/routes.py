from datetime import timedelta
import logging
import secrets

from flask import current_app, flash, redirect, render_template, request, session, url_for
from flask_login import current_user, login_required, login_user, logout_user
from itsdangerous import BadSignature, SignatureExpired, URLSafeTimedSerializer
from sqlalchemy import select
from werkzeug.security import check_password_hash, generate_password_hash

from ..extensions import db, limiter
from ..models import Role, User
from ..models.base import utcnow
from ..services import system_settings
from ..services.audit import log_activity
from ..services.mailer import email_configured, send_emails
from . import bp
from .forms import ForgotPasswordForm, LoginForm, RegisterForm, ResetPasswordForm
from .security import home_url_for, is_safe_next

log = logging.getLogger(__name__)

GENERIC_ERROR = "Incorrect email or password."

# Hash checked when the email doesn't exist, so the response takes as long as
# a real password check (stops attackers discovering which emails are registered).
_DUMMY_HASH = generate_password_hash("not-a-real-password")


def _lockout_policy():
    return system_settings.lockout_policy()


def _register_failure(user):
    max_attempts, minutes = _lockout_policy()
    user.failed_login_attempts += 1
    log_activity("login_failed", user, actor=user,
                 summary=f"Wrong password ({user.failed_login_attempts}/{max_attempts})")
    if user.failed_login_attempts >= max_attempts:
        user.locked_until = utcnow() + timedelta(minutes=minutes)
        user.failed_login_attempts = 0
        log_activity("account_locked", user, actor=user, summary=f"Locked for {minutes} minutes")
    db.session.commit()


@bp.route("/login", methods=["GET", "POST"])
@limiter.limit("10 per minute", methods=["POST"])
def login():
    if current_user.is_authenticated:
        return redirect(home_url_for(current_user))

    form = LoginForm()
    next_path = request.args.get("next")

    if form.validate_on_submit():
        email = form.email.data.strip().lower()
        user = db.session.scalar(select(User).where(User.email == email))

        if user is None:
            check_password_hash(_DUMMY_HASH, form.password.data)
            log_activity("login_failed", entity_type="users", summary=f"Unknown email: {email[:120]}")
            db.session.commit()
            flash(GENERIC_ERROR, "error")
        elif user.is_locked:
            _, minutes = _lockout_policy()
            log_activity("login_blocked", user, actor=user, summary="Login attempt while locked")
            db.session.commit()
            flash(f"Too many failed attempts. Try again in up to {minutes} minutes.", "error")
        elif not user.check_password(form.password.data):
            _register_failure(user)
            flash(GENERIC_ERROR, "error")
        elif not user.is_active:
            # Only revealed after a correct password, so it doesn't leak account status.
            log_activity("login_blocked", user, actor=user, summary="Login attempt on deactivated account")
            db.session.commit()
            flash("This account has been deactivated. Contact an administrator.", "error")
        else:
            user.failed_login_attempts = 0
            user.locked_until = None
            user.last_login_at = utcnow()
            session.clear()  # drop anything from before login (prevents session fixation)
            login_user(user, remember=form.remember.data)
            session.permanent = True
            log_activity("login", user, actor=user, summary="Signed in")
            db.session.commit()
            return redirect(next_path if is_safe_next(next_path) else home_url_for(user))

    return render_template(
        "index.html",
        form=form,
        next_path=next_path,
        registration_enabled=system_settings.get("registration.mode") != "off",
    ), 200


@bp.route("/logout", methods=["POST"])
@login_required
def logout():
    log_activity("logout", current_user, summary="Signed out")
    db.session.commit()
    logout_user()
    session.clear()
    flash("You have been signed out.", "success")
    return redirect(url_for("auth.login"))


def _reset_serializer():
    return URLSafeTimedSerializer(current_app.config["SECRET_KEY"], salt="password-reset")


def _verify_reset_token(token, max_age=1800):
    try:
        data = _reset_serializer().loads(token, max_age=max_age)
    except (BadSignature, SignatureExpired):
        return None
    user = db.session.get(User, data.get("uid"))
    if user is None or not user.is_active or user.session_token != data.get("tok"):
        return None
    return user


@bp.route("/register", methods=["GET", "POST"])
@limiter.limit("10 per minute", methods=["POST"])
def register():
    if current_user.is_authenticated:
        return redirect(home_url_for(current_user))
    mode = system_settings.get("registration.mode")
    if mode == "off":
        flash("Self-registration is currently disabled. Contact an administrator.", "error")
        return redirect(url_for("auth.login"))

    form = RegisterForm()
    allowed_domain = (system_settings.get("registration.allowed_domain") or "").strip().lower().lstrip("@")
    min_len = system_settings.password_min_length()

    if form.validate_on_submit():
        email = form.email.data.strip().lower()
        full_name = form.full_name.data.strip()
        password = form.password.data
        error = None

        if mode == "code":
            expected = (system_settings.get("registration.access_code") or "").strip()
            entered = (form.access_code.data or "").strip()
            if not expected or not secrets.compare_digest(entered, expected):
                error = "Invalid school access code."
        if error is None and allowed_domain and not email.endswith("@" + allowed_domain):
            error = f"Please use your school email address (@{allowed_domain})."
        if error is None and len(password) < min_len:
            error = f"Password must be at least {min_len} characters long."
        if error is None and password != form.confirm_password.data:
            error = "Passwords do not match."
        if error is None and db.session.scalar(select(User.id).where(User.email == email)) is not None:
            error = "An account with this email already exists. Try signing in or resetting your password."

        if error:
            flash(error, "error")
        else:
            role = db.session.scalar(select(Role).where(Role.name == "user"))
            if role is None:
                flash("Registration is temporarily unavailable (default role missing).", "error")
                return redirect(url_for("auth.login"))
            user = User(email=email, full_name=full_name, role=role, last_login_at=utcnow())
            user.set_password(password)
            db.session.add(user)
            db.session.flush()
            log_activity("register", user, actor=user, summary=f"Self-registered ({mode})")
            db.session.commit()
            session.clear()
            login_user(user)
            session.permanent = True
            flash("Welcome! Your account has been created.", "success")
            return redirect(home_url_for(user))

    return render_template(
        "auth/register.html",
        form=form,
        registration_mode=mode,
        allowed_domain=allowed_domain,
        min_password_length=min_len,
    ), 200


@bp.route("/forgot-password", methods=["GET", "POST"])
@limiter.limit("5 per minute", methods=["POST"])
def forgot_password():
    if current_user.is_authenticated:
        return redirect(home_url_for(current_user))
    form = ForgotPasswordForm()
    smtp_ready = email_configured()

    if form.validate_on_submit():
        email = form.email.data.strip().lower()
        user = db.session.scalar(select(User).where(User.email == email))
        if user is not None and user.is_active and smtp_ready:
            token = _reset_serializer().dumps({"uid": user.id, "tok": user.session_token})
            reset_url = url_for("auth.reset_password", token=token, _external=True)
            app_name = system_settings.branding()["name"]
            body = (
                f"Halo {user.full_name},\n\n"
                f"Kami menerima permintaan untuk mengatur ulang kata sandi akun {app_name} Anda.\n"
                f"Buka tautan berikut (berlaku 30 menit):\n\n{reset_url}\n\n"
                f"Jika Anda tidak merasa meminta reset kata sandi, abaikan email ini.\n"
            )
            sent, failed = send_emails([user.email], f"Reset Password - {app_name}", body)
            log_activity("password_reset_requested", user, actor=user,
                         summary=f"Reset email {'sent' if sent else 'failed'}")
            db.session.commit()
        elif user is not None and not smtp_ready:
            log.warning("Password reset requested for %s but SMTP is not configured", email)

        flash("If an active account matches that email, a password reset link has been sent.", "success")
        return redirect(url_for("auth.forgot_password"))

    return render_template("auth/forgot_password.html", form=form, smtp_ready=smtp_ready), 200


@bp.route("/reset-password/<token>", methods=["GET", "POST"])
@limiter.limit("10 per minute", methods=["POST"])
def reset_password(token):
    if current_user.is_authenticated:
        return redirect(home_url_for(current_user))
    user = _verify_reset_token(token)
    if user is None:
        flash("This password reset link is invalid or has expired.", "error")
        return redirect(url_for("auth.forgot_password"))

    form = ResetPasswordForm()
    min_len = system_settings.password_min_length()
    if form.validate_on_submit():
        password = form.password.data
        if len(password) < min_len:
            flash(f"Password must be at least {min_len} characters long.", "error")
        elif password != form.confirm_password.data:
            flash("Passwords do not match.", "error")
        else:
            user.set_password(password)
            user.failed_login_attempts = 0
            user.locked_until = None
            log_activity("password_reset", user, actor=user, summary="Password reset via email link")
            db.session.commit()
            flash("Your password has been updated. Please sign in.", "success")
            return redirect(url_for("auth.login"))

    return render_template("auth/reset_password.html", form=form, min_password_length=min_len), 200
