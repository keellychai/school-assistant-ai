from flask_wtf import FlaskForm
from wtforms import BooleanField, EmailField, PasswordField, StringField
from wtforms.validators import DataRequired, Length


class LoginForm(FlaskForm):
    # Deliberately loose: we only look the address up, so strict RFC/deliverability
    # checks would just reject valid internal domains (e.g. *.test, *.local).
    email = EmailField("Email address", validators=[DataRequired(), Length(max=255)])
    password = PasswordField("Password", validators=[DataRequired(), Length(max=256)])
    remember = BooleanField("Keep me signed in")


class RegisterForm(FlaskForm):
    full_name = StringField("Full name", validators=[DataRequired(), Length(min=2, max=120)])
    email = EmailField("Email address", validators=[DataRequired(), Length(max=255)])
    access_code = StringField("School access code", validators=[Length(max=64)])
    password = PasswordField("Password", validators=[DataRequired(), Length(max=256)])
    confirm_password = PasswordField("Confirm password", validators=[DataRequired(), Length(max=256)])


class ForgotPasswordForm(FlaskForm):
    email = EmailField("Email address", validators=[DataRequired(), Length(max=255)])


class ResetPasswordForm(FlaskForm):
    password = PasswordField("New password", validators=[DataRequired(), Length(max=256)])
    confirm_password = PasswordField("Confirm password", validators=[DataRequired(), Length(max=256)])
