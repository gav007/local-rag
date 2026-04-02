/* ===================================================================
   Local RAG — Frontend Application
   =================================================================== */

(function () {
    "use strict";

    // --- State ---
    let chatHistory = [];
    let isStreaming = false;
    let models = [];

    // --- DOM refs ---
    const $ = (sel) => document.querySelector(sel);
    const messages   = $("#messages");
    const welcome    = $("#welcome");
    const input      = $("#questionInput");
    const sendBtn    = $("#sendBtn");
    const useRagCb   = $("#useRag");
    const docList    = $("#docList");
    const emptyDocs  = $("#emptyDocs");
    const docCount   = $("#docCount");
    const statusBadge = $("#statusBadge");
    const dropZone   = $("#dropZone");
    const fileInput  = $("#fileInput");
    const browseLink = $("#browseLink");
    const uploadProg = $("#uploadProgress");
    const progText   = $("#progressText");
    const progFill   = $("#progressFill");
    const settingsToggle = $("#settingsToggle");
    const settingsPanel  = $("#settingsPanel");
    const chatModelSel   = $("#chatModel");
    const embedModelSel  = $("#embedModel");
    const tempSlider     = $("#temperature");
    const tempValue      = $("#tempValue");
    const chunksSlider   = $("#nResults");
    const chunksValue    = $("#chunksValue");
    const sidebarToggle  = $("#sidebarToggle");
    const sidebar        = $("#sidebar");

    // ===================================================================
    //  Initialisation
    // ===================================================================

    init();

    async function init() {
        bindEvents();
        await checkStatus();
        await loadDocuments();
        // Poll status every 15 s
        setInterval(checkStatus, 15000);
    }

    function bindEvents() {
        // Send message
        sendBtn.addEventListener("click", sendMessage);
        input.addEventListener("keydown", (e) => {
            if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                sendMessage();
            }
        });

        // Auto-resize textarea
        input.addEventListener("input", () => {
            input.style.height = "auto";
            input.style.height = Math.min(input.scrollHeight, 150) + "px";
        });

        // File upload
        browseLink.addEventListener("click", () => fileInput.click());
        dropZone.addEventListener("click", (e) => {
            if (e.target === dropZone || e.target.closest(".upload-zone"))
                fileInput.click();
        });
        fileInput.addEventListener("change", () => {
            if (fileInput.files.length) uploadFiles(fileInput.files);
        });

        // Drag & drop
        dropZone.addEventListener("dragover",  (e) => { e.preventDefault(); dropZone.classList.add("dragover"); });
        dropZone.addEventListener("dragleave", ()  => dropZone.classList.remove("dragover"));
        dropZone.addEventListener("drop", (e) => {
            e.preventDefault();
            dropZone.classList.remove("dragover");
            if (e.dataTransfer.files.length) uploadFiles(e.dataTransfer.files);
        });

        // Settings
        settingsToggle.addEventListener("click", () => {
            const open = settingsPanel.style.display === "none";
            settingsPanel.style.display = open ? "flex" : "none";
            settingsToggle.classList.toggle("open", open);
        });
        tempSlider.addEventListener("input", () => tempValue.textContent = tempSlider.value);
        chunksSlider.addEventListener("input", () => chunksValue.textContent = chunksSlider.value);

        // Mobile sidebar
        sidebarToggle.addEventListener("click", () => sidebar.classList.toggle("open"));

        // Close sidebar on outside click (mobile)
        document.addEventListener("click", (e) => {
            if (window.innerWidth <= 768 &&
                sidebar.classList.contains("open") &&
                !sidebar.contains(e.target) &&
                !sidebarToggle.contains(e.target)) {
                sidebar.classList.remove("open");
            }
        });
    }

    // ===================================================================
    //  Status
    // ===================================================================

    async function checkStatus() {
        try {
            const r = await fetch("/api/status");
            const data = await r.json();

            if (data.ollama) {
                statusBadge.className = "status-badge online";
                statusBadge.innerHTML = `<span class="status-dot"></span><span class="status-text">Ollama online &middot; ${data.total_chunks} chunks</span>`;
            } else {
                statusBadge.className = "status-badge offline";
                statusBadge.innerHTML = `<span class="status-dot"></span><span class="status-text">Ollama offline</span>`;
            }

            // Populate model selects
            models = data.models || [];
            populateModelSelect(chatModelSel, models, "llama3.2:3b");

            const embedModels = models.filter(m =>
                m.includes("embed") || m.includes("nomic") || m.includes("minilm") || m.includes("all-")
            );
            populateModelSelect(embedModelSel,
                embedModels.length ? embedModels : models,
                "nomic-embed-text"
            );

        } catch {
            statusBadge.className = "status-badge offline";
            statusBadge.innerHTML = `<span class="status-dot"></span><span class="status-text">Server offline</span>`;
        }
    }

    function populateModelSelect(select, modelList, defaultVal) {
        const current = select.value;
        select.innerHTML = "";
        if (modelList.length === 0) {
            const opt = document.createElement("option");
            opt.value = defaultVal;
            opt.textContent = defaultVal + " (not yet pulled)";
            select.appendChild(opt);
            return;
        }
        modelList.forEach((m) => {
            const opt = document.createElement("option");
            opt.value = m;
            opt.textContent = m;
            select.appendChild(opt);
        });
        // Restore previous selection or use default
        if (modelList.includes(current)) {
            select.value = current;
        } else if (modelList.includes(defaultVal)) {
            select.value = defaultVal;
        }
    }

    // ===================================================================
    //  Documents
    // ===================================================================

    async function loadDocuments() {
        try {
            const r = await fetch("/api/documents");
            const docs = await r.json();
            renderDocuments(docs);
        } catch {
            // silent
        }
    }

    function renderDocuments(docs) {
        docCount.textContent = docs.length;
        if (docs.length === 0) {
            docList.innerHTML = "";
            docList.appendChild(emptyDocs);
            emptyDocs.style.display = "block";
            return;
        }
        emptyDocs.style.display = "none";
        docList.innerHTML = docs.map((d) => {
            const ext = d.filename.split(".").pop().toUpperCase();
            return `
                <div class="doc-item" data-filename="${escHtml(d.filename)}">
                    <div class="doc-icon">${escHtml(ext)}</div>
                    <div class="doc-info">
                        <div class="doc-name" title="${escHtml(d.filename)}">${escHtml(d.filename)}</div>
                        <div class="doc-meta">${d.chunks} chunks &middot; ${formatChars(d.characters)}</div>
                    </div>
                    <button class="doc-delete" title="Remove document" onclick="window._deleteDoc('${escHtml(d.filename)}')">
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
                    </button>
                </div>
            `;
        }).join("");
    }

    window._deleteDoc = async function (filename) {
        if (!confirm(`Delete "${filename}" and all its chunks?`)) return;
        try {
            await fetch(`/api/documents/${encodeURIComponent(filename)}`, { method: "DELETE" });
            toast("Document removed", "success");
            loadDocuments();
            checkStatus();
        } catch {
            toast("Failed to delete document", "error");
        }
    };

    // ===================================================================
    //  Upload
    // ===================================================================

    async function uploadFiles(files) {
        const embedModel = embedModelSel.value;

        for (const file of files) {
            uploadProg.style.display = "block";
            progText.textContent = `Uploading ${file.name}...`;
            progFill.className = "progress-fill";

            const form = new FormData();
            form.append("file", file);
            form.append("embed_model", embedModel);

            try {
                const r = await fetch("/api/upload", { method: "POST", body: form });
                const data = await r.json();

                if (data.ok) {
                    if (data.background) {
                        // Poll for progress
                        progText.textContent = `Embedding ${file.name}: 0 / ${data.chunks} chunks...`;
                        await pollUploadProgress(file.name, data.chunks);
                    } else {
                        progFill.classList.add("done");
                        progText.textContent = `${file.name}: ${data.chunks} chunks indexed`;
                        toast(`${file.name} uploaded — ${data.chunks} chunks`, "success");
                    }
                } else {
                    progText.textContent = `Error: ${data.error}`;
                    toast(data.error, "error");
                }
            } catch (err) {
                progText.textContent = `Error: ${err.message}`;
                toast(`Upload failed: ${err.message}`, "error");
            }

            await loadDocuments();
            await checkStatus();
        }

        // Hide progress after a moment
        setTimeout(() => { uploadProg.style.display = "none"; }, 4000);
        fileInput.value = "";
    }

    async function pollUploadProgress(filename, totalChunks) {
        return new Promise((resolve) => {
            const poll = async () => {
                try {
                    const r = await fetch(`/api/upload/progress/${encodeURIComponent(filename)}`);
                    const job = await r.json();

                    const pct = totalChunks > 0 ? Math.round((job.progress / totalChunks) * 100) : 0;
                    progFill.style.animation = "none";
                    progFill.style.width = pct + "%";
                    progText.textContent = `Embedding ${filename}: ${job.progress} / ${totalChunks} chunks (${pct}%)`;

                    if (job.status === "done") {
                        progFill.style.width = "100%";
                        progText.textContent = `${filename}: ${job.progress} chunks indexed`;
                        toast(`${filename} — ${job.progress} chunks indexed`, "success");
                        resolve();
                        return;
                    }
                    if (job.status === "error") {
                        progText.textContent = `Error: ${job.error}`;
                        toast(`Embedding failed: ${job.error}`, "error");
                        resolve();
                        return;
                    }
                    setTimeout(poll, 2000);
                } catch {
                    setTimeout(poll, 3000);
                }
            };
            setTimeout(poll, 1500);
        });
    }

    // ===================================================================
    //  Chat
    // ===================================================================

    async function sendMessage() {
        const question = input.value.trim();
        if (!question || isStreaming) return;

        // Hide welcome
        if (welcome) welcome.style.display = "none";

        // Add user message
        appendMessage("user", question);
        chatHistory.push({ role: "user", content: question });

        // Clear input
        input.value = "";
        input.style.height = "auto";

        // Start streaming
        isStreaming = true;
        sendBtn.disabled = true;

        const msgEl = appendMessage("assistant", "");
        const bodyEl = msgEl.querySelector(".message-body");
        const sourcesSection = msgEl.querySelector(".sources-section");

        // Add typing indicator
        const typingEl = document.createElement("div");
        typingEl.className = "typing-indicator";
        typingEl.innerHTML = "<span></span><span></span><span></span>";
        bodyEl.appendChild(typingEl);
        scrollToBottom();

        let fullResponse = "";

        try {
            const response = await fetch("/api/chat", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    question,
                    model: chatModelSel.value,
                    embed_model: embedModelSel.value,
                    use_rag: useRagCb.checked,
                    n_results: parseInt(chunksSlider.value),
                    temperature: parseFloat(tempSlider.value),
                    history: chatHistory.slice(-10),
                }),
            });

            const reader = response.body.getReader();
            const decoder = new TextDecoder();
            let buffer = "";

            while (true) {
                const { done, value } = await reader.read();
                if (done) break;

                buffer += decoder.decode(value, { stream: true });
                const lines = buffer.split("\n");
                buffer = lines.pop(); // keep incomplete line

                for (const line of lines) {
                    if (!line.startsWith("data: ")) continue;
                    const raw = line.slice(6).trim();
                    if (!raw) continue;

                    let data;
                    try { data = JSON.parse(raw); } catch { continue; }

                    if (data.type === "sources" && data.sources && data.sources.length > 0) {
                        renderSources(sourcesSection, data.sources);
                    }

                    if (data.type === "token") {
                        // Remove typing indicator on first token
                        if (typingEl.parentNode) typingEl.remove();
                        fullResponse += data.content;
                        bodyEl.innerHTML = renderMarkdown(fullResponse);
                        scrollToBottom();
                    }

                    if (data.type === "error") {
                        if (typingEl.parentNode) typingEl.remove();
                        bodyEl.innerHTML = `<p style="color:var(--danger)">Error: ${escHtml(data.error)}</p>`;
                    }

                    if (data.type === "done") {
                        if (typingEl.parentNode) typingEl.remove();
                    }
                }
            }
        } catch (err) {
            if (typingEl.parentNode) typingEl.remove();
            bodyEl.innerHTML = `<p style="color:var(--danger)">Connection error: ${escHtml(err.message)}</p>`;
        }

        if (fullResponse) {
            chatHistory.push({ role: "assistant", content: fullResponse });
        }

        isStreaming = false;
        sendBtn.disabled = false;
        input.focus();
    }

    // ===================================================================
    //  Message rendering
    // ===================================================================

    function appendMessage(role, content) {
        const div = document.createElement("div");
        div.className = `message ${role}`;

        const avatarLabel = role === "user" ? "You" : "AI";
        const roleName    = role === "user" ? "You" : "Assistant";

        div.innerHTML = `
            <div class="message-header">
                <div class="message-avatar">${avatarLabel[0]}</div>
                <span class="message-role">${roleName}</span>
            </div>
            <div class="message-body">${content ? renderMarkdown(content) : ""}</div>
            <div class="sources-section"></div>
        `;
        messages.appendChild(div);
        scrollToBottom();
        return div;
    }

    function renderSources(container, sources) {
        if (!sources || sources.length === 0 || sources[0].error) return;

        const id = "src-" + Date.now();
        container.innerHTML = `
            <button class="sources-toggle" onclick="document.getElementById('${id}').classList.toggle('open')">
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H20v20H6.5a2.5 2.5 0 0 1 0-5H20"/></svg>
                ${sources.length} source${sources.length > 1 ? "s" : ""} found
            </button>
            <div class="sources-list" id="${id}">
                ${sources.map(s => `
                    <div class="source-item">
                        <div class="source-filename">${escHtml(s.filename)}</div>
                        <div class="source-score">Relevance: ${(s.score * 100).toFixed(1)}%</div>
                        <div class="source-preview">${escHtml(s.text.substring(0, 250))}${s.text.length > 250 ? "..." : ""}</div>
                    </div>
                `).join("")}
            </div>
        `;
    }

    // ===================================================================
    //  Markdown renderer (lightweight)
    // ===================================================================

    function renderMarkdown(text) {
        if (!text) return "";

        // Escape HTML first (except our own tags we'll add)
        let html = text
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;");

        // Code blocks (``` ... ```)
        html = html.replace(/```(\w*)\n([\s\S]*?)```/g, (_, lang, code) => {
            return `<pre><code>${code.trim()}</code></pre>`;
        });

        // Inline code
        html = html.replace(/`([^`\n]+)`/g, "<code>$1</code>");

        // Bold
        html = html.replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>");

        // Italic
        html = html.replace(/(?<!\*)\*(?!\*)(.+?)(?<!\*)\*(?!\*)/g, "<em>$1</em>");

        // Headings
        html = html.replace(/^### (.+)$/gm, "<h3>$1</h3>");
        html = html.replace(/^## (.+)$/gm, "<h2>$1</h2>");
        html = html.replace(/^# (.+)$/gm, "<h1>$1</h1>");

        // Unordered list items
        html = html.replace(/^[\-\*] (.+)$/gm, "<li>$1</li>");

        // Numbered list items
        html = html.replace(/^\d+\. (.+)$/gm, "<li>$1</li>");

        // Wrap consecutive <li> items
        html = html.replace(/((?:<li>.*<\/li>\n?)+)/g, "<ul>$1</ul>");

        // Paragraphs — split on double newlines
        html = html.split(/\n\n+/).map(block => {
            block = block.trim();
            if (!block) return "";
            // Don't wrap already-block-level elements
            if (/^<(pre|h[1-3]|ul|ol|li|div|blockquote)/.test(block)) return block;
            return `<p>${block.replace(/\n/g, "<br>")}</p>`;
        }).join("\n");

        return html;
    }

    // ===================================================================
    //  Utilities
    // ===================================================================

    function scrollToBottom() {
        requestAnimationFrame(() => {
            messages.scrollTop = messages.scrollHeight;
        });
    }

    function escHtml(s) {
        const d = document.createElement("div");
        d.textContent = s;
        return d.innerHTML;
    }

    function formatChars(n) {
        if (n > 1_000_000) return (n / 1_000_000).toFixed(1) + "M chars";
        if (n > 1_000) return (n / 1_000).toFixed(1) + "K chars";
        return n + " chars";
    }

    function toast(message, type = "info") {
        const container = document.getElementById("toasts");
        const el = document.createElement("div");
        el.className = `toast ${type}`;
        el.textContent = message;
        container.appendChild(el);
        setTimeout(() => {
            el.style.opacity = "0";
            el.style.transition = "opacity 0.3s";
            setTimeout(() => el.remove(), 300);
        }, 4000);
    }

})();
