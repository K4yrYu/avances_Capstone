(() => {
  "use strict";

  document.addEventListener("DOMContentLoaded", () => {
    const root = document.getElementById("chat-sfi");
    const form = document.getElementById("assistant-form");
    const input = document.getElementById("assistant-message");
    const messages = document.getElementById("chat-messages");
    const suggestions = document.getElementById("chat-suggestions");
    const errorBox = document.getElementById("chat-error");
    const submit = document.getElementById("send-assistant-message");
    const clear = document.getElementById("clear-chat");
    const newQueryTip = document.getElementById("new-query-tip");
    const readConversation = document.getElementById("read-conversation");
    const security = window.FerremasSecurity;
    if (!root || !form || !input || !messages || !security) return;

    const {escapeHtml, safeUrl} = security;
    const inputExamples = [
      "Ej.: Necesito pintar una habitación de 20 m².",
      "Ej.: Busco una manguera para lavadora.",
      "Ej.: Quiero reparar una gotera en el techo.",
      "Ej.: ¿Qué herramienta necesito para instalar una repisa?",
      "Ej.: Quiero hacer un piso de cerámica en la cocina.",
      "Ej.: Busco un adhesivo para reparar una mesa de madera.",
      "Ej.: Necesito materiales para un quincho estándar.",
      "Ej.: ¿Qué cañería sirve para agua potable?",
      "Ej.: Quiero instalar piso flotante en un dormitorio.",
      "Ej.: Necesito un maestro para reparar mi techo.",
    ];
    let inputExampleIndex = Math.floor(Math.random() * inputExamples.length);
    const updateInputExample = () => {
      if (!input.value) {
        input.placeholder = inputExamples[inputExampleIndex];
      }
      inputExampleIndex = (inputExampleIndex + 1) % inputExamples.length;
    };
    updateInputExample();
    window.setInterval(updateInputExample, 5000);
    const fallbackImage = safeUrl(root.dataset.placeholderUrl);
    const fallbackMasterImage = safeUrl(root.dataset.masterPlaceholderUrl) || fallbackImage;
    const authenticated = root.dataset.authenticated === "true";
    const userKey = root.dataset.userKey || "guest";
    const sessionOwnerKey = "sfi_assistant_session_owner_v1";
    const conversationStorageKey = `sfi_assistant_conversation_v2:${userKey}`;
    const previousOwner = sessionStorage.getItem(sessionOwnerKey);
    if (previousOwner && previousOwner !== userKey) {
      Object.keys(sessionStorage).forEach(key => {
        if (key.startsWith("sfi_assistant_conversation_") || key.startsWith("sfi_paint_assistant_")) {
          sessionStorage.removeItem(key);
        }
      });
    }
    sessionStorage.setItem(sessionOwnerKey, userKey);
    let history = [];
    let selectedQueryMode = "auto";
    let consultaEnCurso = false;
    let conversationGeneration = 0;
    let activeRequestController = null;
    let conversationEntries = [];
    let calculations = new Map();
    let cartItems = new Map();
    const speechSupported = "speechSynthesis" in window && "SpeechSynthesisUtterance" in window;
    let speechGeneration = 0;
    let activeSpeechButton = null;

    function saveConversation() {
      try {
        sessionStorage.setItem(
          conversationStorageKey,
          JSON.stringify({entries: conversationEntries.slice(-24)}),
        );
      } catch (_error) {
        // El asistente sigue funcionando aunque el navegador bloquee el almacenamiento.
      }
    }

    function rememberMessage(role, text, products = [], masters = [], responseType = "") {
      conversationEntries.push({
        role,
        text: String(text || "").slice(0, 4000),
        // Conservamos todas las tarjetas para restaurar la propuesta completa.
        // El contexto enviado al backend se limita por separado.
        products: Array.isArray(products) ? products : [],
        masters: Array.isArray(masters) ? masters.slice(0, 5) : [],
        responseType: String(responseType || ""),
      });
      conversationEntries = conversationEntries.slice(-24);
      saveConversation();
    }

    function isProfessionalFollowup(message) {
      const normalized = String(message || "").toLocaleLowerCase("es-CL");
      return /(?:maestr[oa]|profesional|especialista|tecnico|tecnica)/.test(normalized);
    }

    function contextualProductEntry(message) {
      const results = [...conversationEntries].reverse().filter(entry =>
        entry.role === "assistant" && Array.isArray(entry.products) && entry.products.length
      );
      if (!results.length) return null;
      const isToolResult = entry => (
        entry.responseType === "seguimiento_herramientas"
        || (
          !entry.responseType
          && entry.products.every(product => /herramienta|protecci[oó]n/i.test(String(product.rol || "")))
        )
      );
      if (isProfessionalFollowup(message) && isToolResult(results[0])) {
        return results.find(entry => !isToolResult(entry)) || results[0];
      }
      return results[0];
    }

    function contextProductIds(message = "") {
      const lastResult = contextualProductEntry(message);
      if (!lastResult) return [];
      return [...new Set(lastResult.products.map(product => Number(product.id)).filter(id => Number.isInteger(id) && id > 0))].slice(0, 60);
    }

    function estimateContext(message = "") {
      const lastResult = contextualProductEntry(message);
      if (!lastResult) return [];
      return lastResult.products.map(product => ({
        id: Number(product.id),
        carrito_cantidad: Number(product.carrito_cantidad) || 1,
        cantidad_requerida: Number(product.cantidad_requerida) || 0,
        rol: String(product.rol || "").slice(0, 100),
        detalle_material: String(product.detalle_material || "").slice(0, 500),
        presentacion_sugerida: String(product.presentacion_sugerida || "").slice(0, 300),
        bloquear_carrito: Boolean(product.bloquear_carrito),
        es_opcional: Boolean(product.es_opcional),
        es_alternativa: Boolean(product.es_alternativa),
        cantidad_pendiente: Boolean(product.cantidad_pendiente),
        incluido_en_total: product.incluido_en_total !== false,
      })).filter(product => Number.isInteger(product.id) && product.id > 0).slice(0, 60);
    }

    function getCookie(name) {
      const prefix = `${name}=`;
      const cookie = document.cookie.split(";").map(value => value.trim()).find(value => value.startsWith(prefix));
      return cookie ? decodeURIComponent(cookie.slice(prefix.length)) : "";
    }

    function firstError(value) {
      if (Array.isArray(value)) return value.map(firstError).filter(Boolean).join(" ");
      if (value && typeof value === "object") return Object.values(value).map(firstError).filter(Boolean).join(" ");
      return typeof value === "string" ? value : "";
    }

    function formatClp(value) {
      return new Intl.NumberFormat("es-CL", {style: "currency", currency: "CLP", maximumFractionDigits: 0}).format(Number(value) || 0);
    }

    function quantityUnit(product, quantity) {
      const unit = String(product.unidad_venta || "unidad").toLowerCase();
      const labels = {
        unidad: ["unidad", "unidades"],
        envase: ["envase", "envases"],
        paquete: ["paquete", "paquetes"],
        caja: ["caja", "cajas"],
        saco: ["saco", "sacos"],
        rollo: ["rollo", "rollos"],
        juego: ["juego", "juegos"],
      };
      const pair = labels[unit] || [unit, unit];
      return Number(quantity) === 1 ? pair[0] : pair[1];
    }

    function scrollToLatest() {
      messages.scrollTo({top: messages.scrollHeight, behavior: "smooth"});
    }

    function setSpeechButtonState(button, active) {
      if (!button) return;
      const icon = button.querySelector("i");
      const label = button.querySelector("span");
      button.classList.toggle("speaking", active);
      button.setAttribute("aria-pressed", active ? "true" : "false");
      const description = active
        ? "Detener lectura"
        : button.id === "read-conversation"
          ? "Leer conversación completa"
          : "Leer mensaje de SFI";
      button.setAttribute("aria-label", description);
      button.title = description;
      if (icon) {
        icon.className = active ? "fa-solid fa-stop" : "fa-solid fa-volume-high";
      }
      if (label && button.id === "read-conversation") {
        label.textContent = active ? "Detener lectura" : "Leer conversación";
      }
    }

    function stopSpeech() {
      speechGeneration += 1;
      window.speechSynthesis?.cancel();
      setSpeechButtonState(activeSpeechButton, false);
      activeSpeechButton = null;
    }

    function speechChunks(text) {
      const clean = String(text || "").replace(/\s+/g, " ").trim();
      if (!clean) return [];
      const sentences = clean.match(/[^.!?]+[.!?]?/g) || [clean];
      const chunks = [];
      let current = "";
      sentences.forEach(sentence => {
        const next = `${current} ${sentence.trim()}`.trim();
        if (current && next.length > 700) {
          chunks.push(current);
          current = sentence.trim();
        } else {
          current = next;
        }
      });
      if (current) chunks.push(current);
      return chunks;
    }

    function preferredSpanishVoice() {
      const voices = window.speechSynthesis?.getVoices?.() || [];
      return voices.find(voice => voice.lang.toLowerCase() === "es-cl")
        || voices.find(voice => voice.lang.toLowerCase().startsWith("es"))
        || null;
    }

    function startSpeech(texts, button) {
      if (!speechSupported) return;
      if (activeSpeechButton === button) {
        stopSpeech();
        return;
      }
      stopSpeech();
      const queue = texts.flatMap(speechChunks);
      if (!queue.length) return;

      const generation = speechGeneration;
      activeSpeechButton = button;
      setSpeechButtonState(button, true);
      let index = 0;

      const speakNext = () => {
        if (generation !== speechGeneration) return;
        if (index >= queue.length) {
          setSpeechButtonState(activeSpeechButton, false);
          activeSpeechButton = null;
          return;
        }
        const utterance = new SpeechSynthesisUtterance(queue[index]);
        index += 1;
        utterance.lang = "es-CL";
        utterance.rate = 1;
        const voice = preferredSpanishVoice();
        if (voice) utterance.voice = voice;
        utterance.addEventListener("end", speakNext, {once: true});
        utterance.addEventListener("error", () => {
          if (generation !== speechGeneration) return;
          setSpeechButtonState(activeSpeechButton, false);
          activeSpeechButton = null;
        }, {once: true});
        window.speechSynthesis.speak(utterance);
      };
      speakNext();
    }

    function attachMessageSpeechButton(article, paragraph) {
      if (!speechSupported || !paragraph?.textContent.trim()) return;
      const button = document.createElement("button");
      button.type = "button";
      button.className = "message-speech-button";
      button.setAttribute("aria-label", "Leer mensaje de SFI");
      button.setAttribute("aria-pressed", "false");
      button.title = "Leer mensaje de SFI";
      button.innerHTML = '<i class="fa-solid fa-volume-high" aria-hidden="true"></i>';
      button.addEventListener("click", () => startSpeech([paragraph.textContent], button));
      article.querySelector(".message-content")?.appendChild(button);
    }

    function decorateAssistantMessage(paragraph) {
      let alternativesSection = false;
      [...paragraph.childNodes].forEach(node => {
        if (node.nodeType !== Node.TEXT_NODE || !node.textContent) return;
        const fragment = document.createDocumentFragment();
        node.textContent.split(/(\n)/).forEach(part => {
          if (part === "\n") {
            fragment.appendChild(document.createTextNode(part));
            return;
          }
          const trimmed = part.trim();
          const isHeading = (
            trimmed.length >= 3
            && trimmed.length <= 80
            && /[A-ZÁÉÍÓÚÑ]/.test(trimmed)
            && trimmed === trimmed.toLocaleUpperCase("es-CL")
            && !trimmed.startsWith("•")
          );
          if (isHeading) {
            alternativesSection = trimmed === "ALTERNATIVAS DISPONIBLES";
            const heading = document.createElement("span");
            heading.className = "assistant-section-heading";
            heading.textContent = part;
            fragment.appendChild(heading);
            return;
          }
          if (alternativesSection && trimmed.startsWith("•")) {
            const alternative = document.createElement("span");
            alternative.className = "assistant-alternative-line";
            alternative.textContent = part;
            fragment.appendChild(alternative);
            return;
          }
          fragment.appendChild(document.createTextNode(part));
        });
        node.replaceWith(fragment);
      });
    }

    function addMessage(role, text) {
      const article = document.createElement("article");
      article.className = `chat-message ${role === "user" ? "user-message" : "assistant-message"}`;
      const avatar = document.createElement("span");
      avatar.className = "message-avatar";
      const icon = document.createElement("i");
      icon.className = role === "user" ? "fa-solid fa-user" : "fa-solid fa-robot";
      avatar.appendChild(icon);
      const content = document.createElement("div");
      content.className = "message-content";
      const paragraph = document.createElement("p");
      const messageText = String(text);
      const markers = role === "assistant" ? [
        { token: "\n\nRESPONDE TODO EN UN MENSAJE\n", className: "assistant-response-notice" },
        { token: "\n\nIMPORTANTE\n", className: "assistant-important-notice" },
      ] : [];
      let cursor = 0;
      let renderedMarker = false;
      while (cursor < messageText.length) {
        const matches = markers
          .map(marker => ({ ...marker, index: messageText.indexOf(marker.token, cursor) }))
          .filter(marker => marker.index >= 0)
          .sort((left, right) => left.index - right.index);
        const marker = matches[0];
        if (!marker) {
          paragraph.appendChild(document.createTextNode(messageText.slice(cursor)));
          break;
        }
        renderedMarker = true;
        paragraph.appendChild(document.createTextNode(messageText.slice(cursor, marker.index)));
        const nextIndexes = markers
          .map(candidate => messageText.indexOf(candidate.token, marker.index + marker.token.length))
          .filter(index => index >= 0);
        const nextIndex = nextIndexes.length ? Math.min(...nextIndexes) : messageText.length;
        const notice = document.createElement("span");
        notice.className = marker.className;
        notice.textContent = messageText.slice(marker.index + 2, nextIndex);
        paragraph.appendChild(notice);
        cursor = nextIndex;
      }
      if (!renderedMarker && !messageText) paragraph.textContent = "";
      if (role === "assistant") decorateAssistantMessage(paragraph);
      content.appendChild(paragraph);
      article.append(avatar, content);
      if (role === "assistant") attachMessageSpeechButton(article, paragraph);
      messages.appendChild(article);
      scrollToLatest();
      return article;
    }

    function masterSearchIsActive(recentHistory) {
      const latestAssistantMessage = [...(recentHistory || [])]
        .reverse()
        .find(entry => entry.role === "assistant");
      const content = String(latestAssistantMessage?.content || "").toLocaleLowerCase("es");
      return (
        /(?:maestro|maestra|profesional)/.test(content)
        && /(?:buscar por comuna|ver todos los disponibles|en qué comuna|que comuna)/.test(content)
      );
    }

    function loadingMessages(message, queryMode, masterFlowActive = false) {
      const normalized = String(message || "").toLocaleLowerCase("es");
      const commonEnd = [
        "Comprobando stock y compatibilidad…",
        "Preparando la respuesta…",
        "Esta consulta requiere algunas comprobaciones adicionales…",
      ];

      if (
        masterFlowActive
        || /\b(?:maestro|maestra|profesional|carpintero|pintor|gasfíter|gasfiter|electricista|ceramista)\b/.test(normalized)
      ) {
        return [
          "Buscando maestros disponibles para tu proyecto…",
          "Revisando especialidad y disponibilidad…",
          "Buscando maestros disponibles para tu proyecto…",
          "Revisando especialidad y disponibilidad…",
          "Preparando los profesionales encontrados…",
        ];
      }

      if (queryMode === "producto") {
        return ["Entendiendo tu búsqueda…", "Revisando el catálogo…", ...commonEnd];
      }
      if (queryMode === "herramienta" || /\b(?:herramienta|taladro|sierra|martillo|atornillador)\b/.test(normalized)) {
        return ["Entendiendo el trabajo que realizarás…", "Buscando herramientas adecuadas…", ...commonEnd];
      }
      if (queryMode === "problema_cotidiano") {
        return ["Interpretando el problema…", "Revisando posibles soluciones…", ...commonEnd];
      }
      if (
        queryMode === "proyecto_reparacion"
        || /\b(?:proyecto|construir|construcción|reparar|arreglar|instalar|hacer|renovar)\b/.test(normalized)
      ) {
        return ["Entendiendo tu proyecto…", "Organizando sus etapas…", "Revisando materiales disponibles…", ...commonEnd];
      }
      return ["Entendiendo tu consulta…", "Revisando el catálogo SFI…", ...commonEnd];
    }

    function addTyping(message, queryMode, masterFlowActive = false) {
      const article = addMessage("assistant", "");
      article.dataset.typing = "true";
      const content = article.querySelector(".message-content");
      const messages = loadingMessages(message, queryMode, masterFlowActive);
      content.innerHTML = (
        '<div class="typing-state" role="status" aria-live="polite">'
        + '<span class="typing-dots" aria-hidden="true"><i></i><i></i><i></i></span>'
        + `<span class="typing-status">${escapeHtml(messages[0])}</span>`
        + '<span class="typing-progress" aria-hidden="true"><i></i></span>'
        + '</div>'
      );
      const status = content.querySelector(".typing-status");
      let currentMessage = 0;
      const timer = window.setInterval(() => {
        if (currentMessage >= messages.length - 1) {
          window.clearInterval(timer);
          return;
        }
        currentMessage += 1;
        status.classList.remove("is-updating");
        status.textContent = messages[currentMessage];
        window.requestAnimationFrame(() => status.classList.add("is-updating"));
      }, 3600);

      return {
        remove() {
          window.clearInterval(timer);
          article.remove();
        },
      };
    }

    function renderProducts(products) {
      if (!Array.isArray(products) || !products.length) return;
      const container = document.createElement("div");
      container.className = "assistant-products";
      container.innerHTML = products.map(product => {
        const id = Math.max(0, Math.trunc(Number(product.id) || 0));
        const image = safeUrl(product.imagen);
        const url = safeUrl(product.url) || `/productos/${id}/`;
        const calculation = product.calculo_carrito;
        if (calculation) calculations.set(id, calculation);
        const cartQuantity = Math.max(1, Number(product.carrito_cantidad) || 1);
        if (id && !calculation) cartItems.set(id, cartQuantity);
        const calculationText = product.cantidad_envases
          ? `<p class="assistant-product-calc">${escapeHtml(product.litros_necesarios)} L · ${escapeHtml(product.cantidad_envases)} envase(s) · Total ${formatClp(product.presupuesto_total)}</p>`
          : product.cantidad_requerida
            ? `<p class="assistant-product-calc">${escapeHtml(product.rol || "Material")} · ${escapeHtml(product.cantidad_requerida)} ${escapeHtml(quantityUnit(product, product.cantidad_requerida))} · Subtotal ${formatClp(product.subtotal)}</p><p class="assistant-product-calc">${escapeHtml(product.detalle_material || "")}</p>`
            : "";
        const optionalText = product.es_opcional
          ? '<p class="assistant-product-optional"><i class="fa-solid fa-circle-info"></i> Opcional · no incluido en el total seleccionado</p>'
          : "";
        const pendingText = product.cantidad_pendiente
          ? '<p class="assistant-product-pending"><i class="fa-solid fa-ruler-combined"></i> Cantidad pendiente de definir</p>'
          : "";
        const suggestedPresentation = product.presentacion_sugerida
          ? `<p class="assistant-product-calc">${escapeHtml(product.presentacion_sugerida)}</p>`
          : "";
        const addButton = product.bloquear_carrito
          ? ""
          : calculation && product.stock_suficiente
          ? `<button type="button" data-chat-add="${id}"><i class="fa-solid fa-cart-plus"></i> Agregar cálculo</button>`
          : id && Number(product.stock) > 0
            ? `<button type="button" data-chat-product="${id}"><i class="fa-solid fa-cart-plus"></i> Agregar ${escapeHtml(cartQuantity)}</button>`
            : "";
        const imageMarkup = image
          ? `<img src="${image}" alt="${escapeHtml(product.nombre || "Producto SFI")}" loading="lazy">`
          : '<span class="assistant-product-no-image"><i class="fa-regular fa-image"></i> Imagen no disponible</span>';
        const metadata = [product.presentacion, product.terminacion]
          .map(value => String(value || "").trim())
          .filter(value => value && value.toLocaleLowerCase("es-CL") !== "no aplica")
          .map(value => `<span>${escapeHtml(value)}</span>`)
          .join("");
        return `<article class="assistant-product"><div class="assistant-product-image">${imageMarkup}</div><div class="assistant-product-body"><small>${escapeHtml(product.rol || product.marca || product.categoria || "SFI")}</small><h3>${escapeHtml(product.nombre || "Producto")}</h3><div class="assistant-product-meta">${metadata}<span>${escapeHtml(product.stock)} disponibles</span></div>${calculationText}${suggestedPresentation}${pendingText}${optionalText}<strong class="assistant-product-price">${formatClp(product.precio)} c/u</strong><div class="assistant-product-actions"><a href="${url}">Ver producto</a>${addButton}</div></div></article>`;
      }).join("");
      messages.appendChild(container);
      container.querySelectorAll("img").forEach(image => image.addEventListener("error", function replaceImage() {
        image.removeEventListener("error", replaceImage);
        image.parentElement.innerHTML = '<span class="assistant-product-no-image"><i class="fa-regular fa-image"></i> Imagen no disponible</span>';
      }));
      scrollToLatest();
    }

    function renderMasters(masters) {
      if (!Array.isArray(masters) || !masters.length) return;
      const container = document.createElement("div");
      container.className = "assistant-masters";
      container.innerHTML = masters.map(master => {
        const id = Math.max(0, Math.trunc(Number(master.id) || 0));
        const image = safeUrl(master.foto) || fallbackMasterImage;
        const url = safeUrl(master.url) || `/maestros/${id}/`;
        const specialties = Array.isArray(master.especialidades) ? master.especialidades : [];
        const communes = Array.isArray(master.comunas) ? master.comunas : [];
        const years = Math.max(0, Math.trunc(Number(master.anos_experiencia) || 0));
        return `<article class="assistant-master"><div class="assistant-master-image"><img src="${image}" alt="Foto profesional de ${escapeHtml(master.nombre || "Maestro SFI")}" loading="lazy"><span><i class="fa-solid fa-circle-check"></i> Verificado por SFI</span></div><div class="assistant-master-body"><small>Maestro disponible</small><h3>${escapeHtml(master.nombre || "Profesional SFI")}</h3><p class="assistant-master-specialties">${escapeHtml(specialties.join(" · "))}</p><ul><li><i class="fa-solid fa-briefcase"></i> ${escapeHtml(years)} ${years === 1 ? "año" : "años"} de experiencia</li><li><i class="fa-solid fa-location-dot"></i> ${escapeHtml(communes.join(" · "))}</li></ul><a href="${url}"><i class="fa-regular fa-address-card"></i> Ver perfil</a></div></article>`;
      }).join("");
      messages.appendChild(container);
      container.querySelectorAll("img").forEach(image => image.addEventListener("error", function replaceMasterImage() {
        image.removeEventListener("error", replaceMasterImage);
        if (fallbackMasterImage) image.src = fallbackMasterImage;
      }));
      scrollToLatest();
    }

    function renderSuggestions(items) {
      suggestions.innerHTML = "";
    }

    function restoreInitialSuggestions() {
      suggestions.innerHTML = "";
      suggestions.classList.remove("is-disabled");
      updateInputExample();
    }

    function setSuggestionsDisabled(disabled) {
      suggestions.querySelectorAll("button").forEach(button => {
        button.disabled = disabled;
        button.setAttribute("aria-disabled", String(disabled));
      });
      suggestions.classList.toggle("is-disabled", disabled);
    }

    async function askAssistant(message) {
      if (consultaEnCurso) return;
      const requestGeneration = conversationGeneration;
      const requestController = new AbortController();
      activeRequestController = requestController;
      consultaEnCurso = true;
      setSuggestionsDisabled(true);
      errorBox.hidden = true;
      if (newQueryTip) newQueryTip.hidden = true;
      addMessage("user", message);
      const historyForRequest = history.slice(-20).map(entry => {
        const content = String(entry.content || "");
        if (content.length <= 4000) return entry;
        return {
          ...entry,
          content: `${content.slice(0, 2850)}\n\n[Contenido intermedio resumido]\n\n${content.slice(-1050)}`,
        };
      });
      const queryModeForRequest = selectedQueryMode;
      selectedQueryMode = "auto";
      history.push({role: "user", content: message});
      const typing = addTyping(
        message,
        queryModeForRequest,
        masterSearchIsActive(historyForRequest),
      );
      submit.disabled = true;
      submit.querySelector("span").textContent = "Pensando...";
      try {
        const response = await fetch(root.dataset.apiUrl, {
          method: "POST",
          signal: requestController.signal,
          credentials: "same-origin",
          headers: {"Content-Type": "application/json", Accept: "application/json", "X-CSRFToken": getCookie("csrftoken")},
          body: JSON.stringify({
            mensaje: message,
            historial: historyForRequest,
            productos_contexto: contextProductIds(message),
            estimacion_contexto: estimateContext(message),
            modo_consulta: queryModeForRequest,
          }),
        });
        const data = await response.json().catch(() => ({}));
        if (requestGeneration !== conversationGeneration) return;
        if (!response.ok) {
          console.error("Error detallado del asistente SFI:", response.status, data);
          throw new Error("El asistente no está disponible en este momento.");
        }
        typing.remove();
        const answer = String(data.mensaje || "Cuéntame un poco más sobre tu proyecto.");
        addMessage("assistant", answer);
        rememberMessage("user", message);
        rememberMessage("assistant", answer, data.productos, data.maestros, data.tipo);
        history.push({role: "assistant", content: answer});
        history = history.slice(-20);
        renderProducts(data.productos);
        renderMasters(data.maestros);
        renderSuggestions(data.sugerencias);
        if (newQueryTip) newQueryTip.hidden = false;
      } catch (error) {
        typing.remove();
        if (error.name === "AbortError" || requestGeneration !== conversationGeneration) return;
        if (
          history.length
          && history[history.length - 1].role === "user"
          && history[history.length - 1].content === message
        ) {
          history.pop();
        }
        console.error("Fallo al consultar el asistente SFI:", error);
        const messageText = "El asistente no está disponible en este momento.";
        addMessage("assistant", messageText);
        errorBox.textContent = messageText;
        errorBox.hidden = false;
      } finally {
        if (activeRequestController === requestController) activeRequestController = null;
        if (requestGeneration !== conversationGeneration) return;
        consultaEnCurso = false;
        submit.disabled = false;
        setSuggestionsDisabled(false);
        submit.querySelector("span").textContent = "Enviar";
        input.focus();
      }
    }

    form.addEventListener("submit", event => {
      event.preventDefault();
      if (consultaEnCurso) return;
      const message = input.value.trim();
      if (message.length < 2) return;
      input.value = "";
      askAssistant(message);
    });

    suggestions.addEventListener("click", event => {
      const visualizerButton = event.target.closest("[data-open-visualizer]");
      if (visualizerButton) {
        document.getElementById("visualizador-pintura")?.scrollIntoView({behavior: "smooth", block: "start"});
        return;
      }
      const button = event.target.closest("[data-suggestion]");
      if (!button || consultaEnCurso || submit.disabled || button.disabled) return;
      selectedQueryMode = button.dataset.queryMode || "auto";
      input.value = button.dataset.suggestion || "";
      form.requestSubmit();
    });

    function showCartToast(message) {
      const toastElement = document.getElementById("cart-toast");
      const messageElement = document.getElementById("cart-toast-message");
      if (messageElement && message) {
        messageElement.textContent = message;
      }
      if (toastElement) {
        if (window.bootstrap && window.bootstrap.Toast) {
          const toast = window.bootstrap.Toast.getOrCreateInstance(toastElement, { delay: 4000 });
          toast.show();
        } else {
          toastElement.classList.add("show");
          setTimeout(() => toastElement.classList.remove("show"), 4000);
        }
      }
    }

    messages.addEventListener("click", async event => {
      const button = event.target.closest("[data-chat-add], [data-chat-product]");
      if (!button || button.disabled) return;
      if (!authenticated) {
        window.location.assign(root.dataset.loginUrl);
        return;
      }
      const isCalculation = Boolean(button.dataset.chatAdd);
      const productId = Number(isCalculation ? button.dataset.chatAdd : button.dataset.chatProduct);
      const payload = isCalculation
        ? calculations.get(productId)
        : {producto: productId, cantidad_producto: cartItems.get(productId)};
      if (!payload || !payload.producto) return;
      button.disabled = true;
      const original = button.innerHTML;
      button.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Agregando…';
      try {
        const response = await fetch(
          isCalculation ? root.dataset.addCartUrl : root.dataset.addProductUrl,
          {
            method: "POST",
            credentials: "same-origin",
            headers: {"Content-Type": "application/json", Accept: "application/json", "X-CSRFToken": getCookie("csrftoken")},
            body: JSON.stringify(payload),
          },
        );
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(firstError(data) || "No fue posible agregar el producto.");

        button.innerHTML = '<i class="fa-solid fa-circle-check"></i> Agregado';
        button.classList.add("added");

        showCartToast(data.message || "Producto agregado al carrito exitosamente.");
      } catch (error) {
        errorBox.textContent = error.message || "No fue posible agregar el producto.";
        errorBox.hidden = false;
        button.disabled = false;
        button.innerHTML = original;
      }
    });

    if (!speechSupported && readConversation) readConversation.hidden = true;
    messages.querySelectorAll(".assistant-message").forEach(article => {
      attachMessageSpeechButton(article, article.querySelector(".message-content p"));
    });
    readConversation?.addEventListener("click", () => {
      const conversation = [...messages.querySelectorAll(".chat-message")]
        .map(article => {
          const text = article.querySelector(".message-content p")?.textContent.trim();
          if (!text) return "";
          const speaker = article.classList.contains("user-message") ? "Tú" : "Asistente SFI";
          return `${speaker}: ${text}`;
        })
        .filter(Boolean);
      startSpeech(conversation, readConversation);
    });

    clear.addEventListener("click", () => {
      stopSpeech();
      conversationGeneration += 1;
      activeRequestController?.abort();
      activeRequestController = null;
      consultaEnCurso = false;
      history = [];
      conversationEntries = [];
      sessionStorage.removeItem(conversationStorageKey);
      calculations = new Map();
      cartItems = new Map();
      selectedQueryMode = "auto";
      messages.innerHTML = "";
      addMessage("assistant", "Hola, soy el asistente SFI. Cuéntame qué necesitas para tu proyecto.");
      restoreInitialSuggestions();
      setSuggestionsDisabled(false);
      errorBox.hidden = true;
      if (newQueryTip) newQueryTip.hidden = true;
      input.value = "";
      submit.disabled = false;
      submit.querySelector("span").textContent = "Enviar";
      input.focus();
    });

    input.addEventListener("keydown", event => {
      if (event.key === "Enter" && !event.shiftKey) {
        event.preventDefault();
        form.requestSubmit();
      }
    });

    function restoreConversation() {
      let stored;
      try {
        stored = JSON.parse(sessionStorage.getItem(conversationStorageKey) || "null");
      } catch (_error) {
        return;
      }
      if (!stored || !Array.isArray(stored.entries) || !stored.entries.length) return;
      conversationEntries = stored.entries.filter(entry => (
        entry
        && ["user", "assistant"].includes(entry.role)
        && typeof entry.text === "string"
      )).slice(-24);
      if (!conversationEntries.length) return;
      messages.innerHTML = "";
      conversationEntries.forEach(entry => {
        addMessage(entry.role, entry.text);
        if (entry.role === "assistant") {
          renderProducts(entry.products);
          renderMasters(entry.masters);
        }
      });
      history = conversationEntries.slice(-20).map(entry => ({
        role: entry.role,
        content: entry.text.slice(0, 4000),
      }));
      if (newQueryTip && conversationEntries.some(entry => entry.role === "assistant")) {
        newQueryTip.hidden = false;
      }
      scrollToLatest();
    }

    restoreConversation();
    window.addEventListener("pagehide", stopSpeech);
  });
})();
