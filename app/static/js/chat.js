// AI Chat page. Everything shown comes from /api/chat/* (assistant settings,
// suggested questions, follow-ups, history). User text is always inserted as
// text; answer HTML comes from the server's safe Markdown renderer.

import { api } from "../admin/js/api.js";
import { el, relativeTime, formatDateTime } from "../admin/js/ui.js";

const $ = (id) => document.getElementById(id);
const messages = $("chat-messages");
const form = $("chat-form");
const input = $("question-input");
const sendButton = $("send-button");
const historyPanel = $("chat-history");
const historyToggle = $("history-toggle");
const pickerPanel = $("question-picker");
const pickerToggle = $("picker-toggle");
const pickerSearch = $("picker-search");
const pickerList = $("picker-list");

// Small notes shown under answers follow the language chosen in System settings.
const TEXT = document.documentElement.lang === "id"
    ? {
        review: "Informasi ini belum ada di data sekolah. Pertanyaan Anda sudah diteruskan agar bisa dilengkapi.",
        pickerButton: "Pilih pertanyaan",
        pickerSearch: "Cari pertanyaan…",
        pickerEmpty: "Tidak ada pertanyaan yang cocok.",
        you: "Anda",
        historyEmpty: "Percakapan Anda akan muncul di sini.",
        tryAsking: "Coba tanyakan",
        related: "Pertanyaan terkait",
        source: "Sumber",
        aiAnswer: "Jawaban AI",
        rateUp: "Jawaban membantu",
        rateDown: "Jawaban kurang tepat",
        deleteChat: "Hapus percakapan",
        confirmDelete: "Hapus percakapan ini dari riwayat?",
        typing: "Asisten sedang mengetik",
        charsLeft: (n) => `${n} karakter tersisa · `,
        rateLimit: "Anda mengirim pesan terlalu cepat. Tunggu sebentar lalu coba lagi.",
        sendError: "Terjadi kesalahan. Silakan coba lagi.",
        sessionNotFound: "Percakapan tersebut tidak tersedia.",
        loadError: "Asisten AI gagal dimuat. Muat ulang halaman untuk mencoba lagi.",
    }
    : {
        review: "I couldn't find this in the school's information yet. Your question has been passed on so it can be added.",
        pickerButton: "Questions",
        pickerSearch: "Search questions…",
        pickerEmpty: "No matching questions.",
        you: "You",
        historyEmpty: "Your conversations will appear here.",
        tryAsking: "Try asking",
        related: "Related questions",
        source: "Source",
        aiAnswer: "AI answer",
        rateUp: "Helpful answer",
        rateDown: "Not helpful",
        deleteChat: "Delete conversation",
        confirmDelete: "Remove this conversation from history?",
        typing: "Assistant is typing",
        charsLeft: (n) => `${n} characters left · `,
        rateLimit: "You're sending messages too quickly. Wait a moment and try again.",
        sendError: "Something went wrong. Please try again.",
        sessionNotFound: "That conversation isn't available.",
        loadError: "AI Chat couldn't load. Refresh the page to try again.",
    };

function svgIcon(pathD, viewBox = "0 0 20 20") {
    const ns = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(ns, "svg");
    svg.setAttribute("viewBox", viewBox);
    svg.setAttribute("width", "14");
    svg.setAttribute("height", "14");
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", "1.7");
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("stroke-linejoin", "round");
    svg.setAttribute("aria-hidden", "true");
    const path = document.createElementNS(ns, "path");
    path.setAttribute("d", pathD);
    svg.append(path);
    return svg;
}

const THUMB_UP_PATH = "M6 9.5V17H3.5A1.5 1.5 0 0 1 2 15.5v-4.5A1.5 1.5 0 0 1 3.5 9.5H6Zm0 0 3.2-6a1.5 1.5 0 0 1 2.8.7V8h4.2a1.5 1.5 0 0 1 1.48 1.76l-.9 5.5A1.5 1.5 0 0 1 15.3 17H6";
const THUMB_DOWN_PATH = "M6 10.5V3H3.5A1.5 1.5 0 0 0 2 4.5V9a1.5 1.5 0 0 0 1.5 1.5H6Zm0 0 3.2 6a1.5 1.5 0 0 0 2.8-.7V12h4.2a1.5 1.5 0 0 0 1.48-1.76l-.9-5.5A1.5 1.5 0 0 0 15.3 3H6";
const TRASH_PATH = "M4 5.5h12M8 5.5V4a1 1 0 0 1 1-1h2a1 1 0 0 1 1 1v1.5m-6.5 0 .7 10a1.2 1.2 0 0 0 1.2 1.1h5.2a1.2 1.2 0 0 0 1.2-1.1l.7-10";

let config = null;
let sessionId = null;
let sending = false;

// ---------- rendering ----------

function avatar(node) {
    node.replaceChildren();
    if (config.assistant.avatar_url) node.append(el("img", { src: config.assistant.avatar_url, alt: "" }));
    else node.textContent = (config.assistant.name || "A").trim().slice(0, 1).toUpperCase();
}

function scrollToEnd() {
    messages.scrollTop = messages.scrollHeight;
}

function chips(items, label) {
    if (!items.length) return null;
    return el("div", { class: "suggestion-area", role: "group", "aria-label": label },
        el("span", {}, label.toUpperCase()),
        el("div", { class: "suggestion-list" }, ...items.map((q) =>
            el("button", { type: "button", class: "suggestion-chip", onclick: () => send(q.text, q.id) }, q.text))));
}

function botRow(...content) {
    const icon = el("div", { class: "message-avatar", "aria-hidden": "true" });
    avatar(icon);
    return el("div", { class: "message-row assistant-row" }, icon, el("div", { class: "message-bubble" }, ...content));
}

function renderWelcome() {
    const greeting = config.assistant.initial_greeting;
    messages.replaceChildren(botRow(
        el("p", {}, config.assistant.welcome_message),
        greeting ? el("p", {}, greeting) : null,
        el("span", { class: "message-time" }, config.assistant.name),
    ));
    const suggested = chips(config.suggested, TEXT.tryAsking);
    if (suggested) messages.append(suggested);
    messages.setAttribute("aria-busy", "false");
}

function userRow(message) {
    return el("div", { class: "message-row user-row" }, el("div", { class: "message-bubble" },
        el("p", {}, message.text),
        el("span", { class: "message-time", title: message.created_at ? formatDateTime(message.created_at) : "" }, TEXT.you)));
}

async function submitFeedback(message, value, upBtn, downBtn) {
    const next = message.feedback === value ? null : value;
    try {
        const res = await api(`/api/chat/messages/${message.id}/feedback`, {
            method: "POST",
            body: { feedback: next },
        });
        message.feedback = res.feedback;
        upBtn.classList.toggle("is-active", message.feedback === "up");
        downBtn.classList.toggle("is-active", message.feedback === "down");
        upBtn.setAttribute("aria-pressed", String(message.feedback === "up"));
        downBtn.setAttribute("aria-pressed", String(message.feedback === "down"));
    } catch { /* ignore transient feedback errors */ }
}

function replyRow(message) {
    const body = el("div", { class: "answer-content" });
    body.innerHTML = message.html;  // server-rendered, sanitised Markdown
    body.querySelectorAll("a[href^='http']").forEach((a) => { a.target = "_blank"; a.rel = "noopener noreferrer"; });

    const links = message.links.length ? el("ul", { class: "answer-links" }, ...message.links.map((link) =>
        el("li", {}, el("a", { href: link.url, ...(link.external ? { target: "_blank", rel: "noopener noreferrer" } : {}) },
            link.label, link.external ? " ↗" : "")))) : null;
    const source = message.source ? el("div", { class: "source-card" },
        el("span", {}, message.source.type === "ai" ? TEXT.aiAnswer : TEXT.source), el("strong", {}, message.source.title)) : null;
    const review = message.resolved_by === "fallback" ? el("div", { class: "review-note" }, TEXT.review) : null;

    let actions = null;
    if (message.id) {
        const upBtn = el("button", {
            type: "button",
            class: `feedback-btn${message.feedback === "up" ? " is-active" : ""}`,
            "aria-label": TEXT.rateUp,
            "aria-pressed": String(message.feedback === "up"),
            title: TEXT.rateUp,
        }, svgIcon(THUMB_UP_PATH));
        const downBtn = el("button", {
            type: "button",
            class: `feedback-btn${message.feedback === "down" ? " is-active" : ""}`,
            "aria-label": TEXT.rateDown,
            "aria-pressed": String(message.feedback === "down"),
            title: TEXT.rateDown,
        }, svgIcon(THUMB_DOWN_PATH));
        upBtn.addEventListener("click", () => submitFeedback(message, "up", upBtn, downBtn));
        downBtn.addEventListener("click", () => submitFeedback(message, "down", upBtn, downBtn));
        actions = el("div", { class: "message-actions" }, upBtn, downBtn);
    }

    const meta = el("div", { class: "message-meta" },
        el("span", { class: "message-time", title: formatDateTime(message.created_at) }, config.assistant.name),
        actions);
    const row = botRow(body, links, source, review, meta);
    row.dataset.messageId = message.id;
    return row;
}

function showFollowUps(message) {
    messages.querySelectorAll(".follow-ups").forEach((n) => n.remove());
    const group = chips(message.follow_ups || [], TEXT.related);
    if (group) { group.classList.add("follow-ups"); messages.append(group); }
}

function renderPicker(filter = "") {
    const categories = config?.categories || [];
    const term = filter.trim().toLowerCase();
    const sections = [];
    for (const cat of categories) {
        const matched = term
            ? cat.questions.filter((q) => q.text.toLowerCase().includes(term) || cat.name.toLowerCase().includes(term))
            : cat.questions;
        if (!matched.length) continue;
        sections.push(el("div", { class: "picker-group" },
            el("div", { class: "picker-category" }, cat.name),
            el("div", { class: "picker-items" }, ...matched.map((q) =>
                el("button", { type: "button", class: "picker-item", onclick: () => { setPickerOpen(false); send(q.text, q.id); } }, q.text))),
        ));
    }
    pickerList.replaceChildren(...(sections.length ? sections : [el("p", { class: "picker-empty" }, TEXT.pickerEmpty)]));
}

function setPickerOpen(open) {
    pickerPanel.hidden = !open;
    pickerToggle.setAttribute("aria-expanded", String(open));
    if (open) {
        pickerSearch.value = "";
        renderPicker();
        pickerSearch.focus();
    }
}

function typingRow() {
    return botRow(el("div", { class: "typing", "aria-label": TEXT.typing }, el("i"), el("i"), el("i")));
}

// ---------- history ----------

function setUrl() {
    const url = new URL(window.location.href);
    url.searchParams.delete("ask");
    url.searchParams.delete("q");
    if (sessionId && config.features.chat_history) url.searchParams.set("c", sessionId);
    else url.searchParams.delete("c");
    history.replaceState(null, "", url.pathname + url.search);
}

async function removeSession(id) {
    if (sending) return;
    if (!window.confirm(TEXT.confirmDelete)) return;
    try {
        await api(`/api/chat/sessions/${encodeURIComponent(id)}`, { method: "DELETE" });
        if (sessionId === id) {
            sessionId = null;
            setUrl();
            renderWelcome();
        }
        loadHistory();
    } catch (error) {
        notice(error.message || TEXT.sendError);
    }
}

async function loadHistory() {
    if (!config.features.chat_history) return;
    try {
        const data = await api("/api/chat/sessions");
        const list = $("history-list");
        list.replaceChildren(...(data.items.length ? data.items.map((s) => el("li", { class: "history-row" },
            el("button", { type: "button", class: `history-item${s.id === sessionId ? " is-active" : ""}`,
                "aria-current": s.id === sessionId ? "true" : null, onclick: () => openSession(s.id) },
                el("strong", {}, s.title), el("small", {}, relativeTime(s.last_message_at))),
            el("button", {
                type: "button",
                class: "history-delete",
                "aria-label": TEXT.deleteChat,
                title: TEXT.deleteChat,
                onclick: (e) => { e.stopPropagation(); removeSession(s.id); },
            }, svgIcon(TRASH_PATH)))) :
            [el("li", { class: "history-empty" }, TEXT.historyEmpty)]));
    } catch { /* the chat itself still works */ }
}

async function openSession(id) {
    if (sending) return;
    closeHistoryOnMobile();
    messages.setAttribute("aria-busy", "true");
    try {
        const data = await api(`/api/chat/sessions/${encodeURIComponent(id)}`);
        sessionId = data.id;
        messages.replaceChildren(...data.messages.map((m) => (m.role === "user" ? userRow(m) : replyRow(m))));
        const last = data.messages.at(-1);
        if (last?.role === "assistant") showFollowUps(last);
        setUrl();
        scrollToEnd();
        loadHistory();
    } catch (error) {
        sessionId = null;
        setUrl();
        renderWelcome();
        notice(error.status === 404 ? TEXT.sessionNotFound : error.message);
    } finally {
        messages.setAttribute("aria-busy", "false");
    }
}

function newConversation() {
    if (sending) return;
    sessionId = null;
    setUrl();
    renderWelcome();
    loadHistory();
    closeHistoryOnMobile();
    input.focus();
}

function closeHistoryOnMobile() {
    if (window.matchMedia("(max-width: 900px)").matches) {
        historyPanel.classList.remove("is-open");
        historyToggle.setAttribute("aria-expanded", "false");
    }
}

// ---------- sending ----------

function notice(text) {
    messages.append(el("div", { class: "chat-notice", role: "alert" }, text));
    scrollToEnd();
}

async function send(text, questionId = null) {
    text = (text || "").trim();
    if (!text || sending) return;
    sending = true;
    sendButton.disabled = true;
    messages.querySelectorAll(".suggestion-area").forEach((n) => n.remove());
    messages.querySelectorAll(".chat-notice").forEach((n) => n.remove());

    const pending = userRow({ text });
    const typing = typingRow();
    messages.append(pending, typing);
    input.value = "";
    autosize();
    scrollToEnd();

    try {
        const data = await api("/api/chat/messages", {
            method: "POST", body: { message: text, session_id: sessionId, question_id: questionId },
        });
        sessionId = data.session_id;
        typing.replaceWith(replyRow(data.reply));
        showFollowUps(data.reply);
        setUrl();
        loadHistory();
    } catch (error) {
        typing.remove();
        pending.remove();
        input.value = text;
        autosize();
        notice(error.status === 429 ? TEXT.rateLimit
            : (error.fields?.message || error.message || TEXT.sendError));
    } finally {
        sending = false;
        sendButton.disabled = false;
        scrollToEnd();
        input.focus();
    }
}

// ---------- input ----------

function autosize() {
    input.style.height = "auto";
    input.style.height = `${Math.min(input.scrollHeight, 160)}px`;
    const left = (config?.max_length || 500) - input.value.length;
    $("char-count").textContent = left <= 100 ? TEXT.charsLeft(left) : "";
}

input.addEventListener("input", autosize);
input.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
        event.preventDefault();
        form.requestSubmit();
    }
});
form.addEventListener("submit", (event) => { event.preventDefault(); send(input.value); });
document.querySelectorAll("[data-new-chat]").forEach((b) => b.addEventListener("click", newConversation));
historyToggle.addEventListener("click", () => {
    const open = historyPanel.classList.toggle("is-open");
    historyToggle.setAttribute("aria-expanded", String(open));
});
pickerToggle.addEventListener("click", () => setPickerOpen(pickerPanel.hidden));
$("picker-close").addEventListener("click", () => setPickerOpen(false));
pickerSearch.addEventListener("input", () => renderPicker(pickerSearch.value));
document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !pickerPanel.hidden) setPickerOpen(false);
});
document.addEventListener("click", (event) => {
    if (!pickerPanel.hidden && !pickerPanel.contains(event.target) && !pickerToggle.contains(event.target)) {
        setPickerOpen(false);
    }
});

// ---------- start ----------

async function init() {
    try {
        config = await api("/api/chat/config");
    } catch (error) {
        messages.replaceChildren(el("div", { class: "chat-notice", role: "alert" }, TEXT.loadError));
        return;
    }
    avatar($("bot-avatar"));
    $("bot-name").textContent = config.assistant.name;
    input.maxLength = config.max_length;
    pickerToggle.textContent = TEXT.pickerButton;
    pickerSearch.placeholder = TEXT.pickerSearch;
    if ((config.categories || []).length) pickerToggle.hidden = false;
    if (config.features.chat_history) {
        historyPanel.hidden = false;
        historyToggle.hidden = false;
        document.getElementById("chat-layout").classList.add("has-history");
    }

    const params = new URLSearchParams(window.location.search);
    if (params.get("c") && config.features.chat_history) {
        await openSession(params.get("c"));
    } else {
        renderWelcome();
        loadHistory();
        // Arriving from a suggested question on the dashboard
        const ask = params.get("ask");
        if (params.get("q")) send(params.get("q"), ask && /^\d+$/.test(ask) ? Number(ask) : null);
    }
    autosize();
    input.focus();
}

init();
