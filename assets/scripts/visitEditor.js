(function () {
  const app = (window.EmbryoApp = window.EmbryoApp || {});
  const DEFAULT_OPERATOR_NAME = "Antonio Spezzigu";
  const editorState = {
    attachmentDrafts: [],
    protocolEventDrafts: [],
    editingProtocolEventId: null,
    editingVisit: null,
    pendingVisitId: null,
    pendingPregnancyCheckId: null,
    dirty: false,
    revision: 0,
    saving: false,
  };
  let leaveDialogPending = false;

  function createEmptyDraftState(message) {
    return `<div class="empty-state">${message}</div>`;
  }

  function escapeEventText(value) {
    return String(value || "").replace(/[&<>"']/g, (character) => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
    })[character]);
  }

  function roundNormalized(value, max) {
    if (value === null || value === undefined || !max) {
      return null;
    }

    return Math.round((value / max) * 1000) / 1000;
  }

  function toCanvasPosition(side, structure) {
    const canvas = app.dom.refs.canvases[side];

    if (
      structure.position &&
      structure.position.normalized &&
      structure.position.x !== null &&
      structure.position.x !== undefined &&
      structure.position.y !== null &&
      structure.position.y !== undefined
    ) {
      return {
        x: app.utils.clamp(structure.position.x * canvas.width, 18, canvas.width - 18),
        y: app.utils.clamp(structure.position.y * canvas.height, 18, canvas.height - 18),
      };
    }

    if (structure.clockHour) {
      const centerX = canvas.width / 2;
      const centerY = canvas.height / 2;
      const radiusX = canvas.width * 0.3;
      const radiusY = canvas.height * 0.28;
      const angle = (structure.clockHour / 12) * Math.PI * 2 - Math.PI / 2;

      return {
        x: app.utils.clamp(centerX + radiusX * Math.cos(angle), 18, canvas.width - 18),
        y: app.utils.clamp(centerY + radiusY * Math.sin(angle), 18, canvas.height - 18),
      };
    }

    return app.utils.randomOvaryPosition(canvas);
  }

  function inferClockHour(side, structure) {
    if (structure.clockHour) {
      return structure.clockHour;
    }

    const canvas = app.dom.refs.canvases[side];

    if (!canvas) {
      return null;
    }

    const centerX = canvas.width / 2;
    const centerY = canvas.height / 2;
    const angle = Math.atan2(structure.y - centerY, structure.x - centerX);
    const normalizedAngle = (angle + Math.PI / 2 + Math.PI * 2) % (Math.PI * 2);
    const rawHour = Math.round((normalizedAngle / (Math.PI * 2)) * 12);

    return rawHour === 0 ? 12 : rawHour;
  }

  function mapEditorTypeToDomain(type) {
    if (type === "ov") {
      return "ovulation";
    }

    if (type === "cl") {
      return "corpus_luteum";
    }

    if (type === "cyst") {
      return "cyst";
    }

    return "follicle";
  }

  function mapDomainTypeToEditor(type) {
    if (type === "ovulation") {
      return "ov";
    }

    if (type === "corpus_luteum") {
      return "cl";
    }

    if (type === "cyst") {
      return "cyst";
    }

    return "fol";
  }

  function getAttachmentTypeLabel(type) {
    const labels = {
      image: "Immagine",
      snapshot: "Snapshot",
      video: "Video",
      document: "Documento",
      report: "Referto",
    };

    return labels[type] || type || "Allegato";
  }

  function getEventTypeLabel(type) {
    const labels = {
      hormone: "Ormone",
      device_inserted: "Dispositivo inserito",
      device_removed: "Dispositivo rimosso",
      estrus_observed: "Estro osservato",
      ai: "IA",
      et: "ET",
      natural_mating: "Monta naturale",
      pregnancy_diagnosis: "Diagnosi gravidanza",
      clinical_note: "Nota clinica",
      other: "Altro",
    };

    return labels[type] || type;
  }

  function parsePathologyFlags(rawValue) {
    return String(rawValue || "")
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean);
  }

  function readFileAsDataUrl(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();

      reader.onload = () => {
        resolve(String(reader.result || ""));
      };

      reader.onerror = () => {
        reject(reader.error || new Error("Impossibile leggere il file"));
      };

      reader.readAsDataURL(file);
    });
  }

  function inferAttachmentType(file) {
    const mimeType = String(file.type || "").toLowerCase();
    const fileName = String(file.name || "").toLowerCase();

    if (mimeType.indexOf("image/") === 0) {
      return "image";
    }

    if (mimeType.indexOf("video/") === 0) {
      return "video";
    }

    if (mimeType === "application/pdf" || /\.pdf$/i.test(fileName)) {
      return "report";
    }

    return "document";
  }

  function setEditingVisit(visit) {
    editorState.editingVisit = visit;
    updateSaveVisitButtonLabel();
    app.dom.refs.editorModeBadge.textContent = visit ? `MOD ${app.utils.formatShortDateTime(visit.visitAt)}` : "NUOVA";
  }

  function getSaveVisitButtonLabel() {
    if (editorState.saving) {
      return editorState.editingVisit ? "Aggiornamento..." : "Salvataggio...";
    }

    if (editorState.editingVisit) {
      return editorState.dirty ? "Aggiorna visita" : "Visita salvata";
    }

    return "Salva nuova visita";
  }

  function getSaveVisitButtons() {
    const refs = app.dom?.refs;
    return refs?.saveVisitButtons || (refs?.saveVisitBtn ? [refs.saveVisitBtn] : []);
  }

  function updateSaveVisitButtonLabel() {
    const label = getSaveVisitButtonLabel();
    const disabled = editorState.saving || (Boolean(editorState.editingVisit) && !editorState.dirty);
    getSaveVisitButtons().forEach((button) => {
      button.textContent = label;
      button.disabled = disabled;
    });
  }

  function warnBeforeLeavingUnsaved(event) {
    event.preventDefault();
    event.returnValue = true;
  }

  function setEditorDirty(dirty) {
    const nextDirty = Boolean(dirty);
    if (editorState.dirty !== nextDirty) {
      if (nextDirty) {
        window.addEventListener("beforeunload", warnBeforeLeavingUnsaved);
      } else {
        window.removeEventListener("beforeunload", warnBeforeLeavingUnsaved);
      }
      editorState.dirty = nextDirty;
    }
    updateSaveVisitButtonLabel();
  }

  function markEditorDirty() {
    editorState.revision += 1;
    setEditorDirty(true);
  }

  function setLeaveDialogBusy(busy) {
    app.dom.refs.unsavedVisitDialog.querySelectorAll("button").forEach((button) => {
      button.disabled = busy;
    });
  }

  function canSwapOvarySides() {
    return !editorState.saving && !app.state.pendingCL && app.session.hasOvaryStructures();
  }

  function refreshOvarySwapButton() {
    app.dom.refs.swapOvarySidesBtn.disabled = !canSwapOvarySides();
  }

  function swapOvarySides() {
    if (!canSwapOvarySides()) {
      return;
    }

    app.session.swapOvarySides();
    app.canvas.drawAll();
    markEditorDirty();
    app.ui.addLog("B", "Scambio rilievi SX/DX", "tap");
    app.ui.toast("Rilievi scambiati tra SX e DX");
  }

  function buildStructures(side) {
    const canvas = app.dom.refs.canvases[side];

    return app.session.getStructures(side).map((structure) => {
      const mappedType = mapEditorTypeToDomain(structure.type);
      const isCL = mappedType === "corpus_luteum";

      return {
        side,
        type: mappedType,
        sizeMm: (mappedType === "follicle" || mappedType === "cyst") && structure.size != null ? Number(structure.size) : null,
        clAreaMm2: isCL ? structure.clSurf ?? null : null,
        clCavityAreaMm2: isCL ? structure.clCavityAreaMm2 ?? null : null,
        clNetAreaMm2: isCL ? structure.clNetAreaMm2 ?? null : null,
        clDiameterMm: null,
        isCavitary: isCL ? structure.isCavitary ?? null : null,
        dopplerPerfusionScore: null,
        clockHour: inferClockHour(side, structure),
        position: {
          x: roundNormalized(structure.x, canvas.width),
          y: roundNormalized(structure.y, canvas.height),
          normalized: true,
        },
        source: structure.source || "manual_entry",
        notes: "",
      };
    });
  }

  function buildHeadline(totalCounts, pregnancyStatus) {
    const parts = [];

    if (totalCounts.totalFollicles > 0) {
      parts.push(`${totalCounts.totalFollicles} follicoli`);
    }

    if (totalCounts.ovulations > 0) {
      parts.push(`${totalCounts.ovulations} OV`);
    }

    if (totalCounts.corporaLutea > 0) {
      parts.push(`${totalCounts.corporaLutea} CL`);
    }

    if (totalCounts.cysts > 0) {
      parts.push(`${totalCounts.cysts} cisti`);
    }

    if (pregnancyStatus && pregnancyStatus !== "unknown") {
      parts.push(app.utils.humanizeEnum(app.config.pregnancyStatusLabels, pregnancyStatus, pregnancyStatus).toLowerCase());
    }

    return parts.length ? parts.join(", ") : "Visita ecografica";
  }

  function buildShortText(uterus) {
    return `T${uterus.tone || "-"} V${uterus.vascularization || "-"} L${uterus.luminalFluid || "-"}`;
  }

  function getDefaultOperatorName() {
    const authSession =
      app.data && app.data.authSession
        ? app.data.authSession
        : app.auth && typeof app.auth.getCurrentSession === "function"
          ? app.auth.getCurrentSession()
          : null;

    return (authSession && authSession.displayName) || DEFAULT_OPERATOR_NAME;
  }

  function getLocalDateParts(value, preferDatePrefix) {
    const raw = String(value || "").trim();

    if (preferDatePrefix) {
      const dateOnlyMatch = raw.match(/^(\d{4})-(\d{2})-(\d{2})/);
      if (dateOnlyMatch) {
        return {
          year: Number(dateOnlyMatch[1]),
          month: Number(dateOnlyMatch[2]),
          day: Number(dateOnlyMatch[3]),
        };
      }
    }

    const parsed = new Date(raw);
    if (Number.isNaN(parsed.getTime())) {
      return null;
    }

    return {
      year: parsed.getFullYear(),
      month: parsed.getMonth() + 1,
      day: parsed.getDate(),
    };
  }

  function toUtcDateOnly(parts) {
    return new Date(Date.UTC(parts.year, parts.month - 1, parts.day));
  }

  function calculatePostPartumDays(lastParturitionDate, visitAt) {
    const parturition = getLocalDateParts(lastParturitionDate, true);
    const visit = getLocalDateParts(visitAt, false);

    if (!parturition || !visit) {
      return "";
    }

    const diffMs = toUtcDateOnly(visit).getTime() - toUtcDateOnly(parturition).getTime();

    if (diffMs < 0) {
      return "";
    }

    return Math.round(diffMs / (24 * 60 * 60 * 1000));
  }

  function updatePostPartumDaysDisplay() {
    if (!app.dom || !app.dom.refs || !app.dom.refs.postPartumDaysInput) {
      return;
    }

    const selectedAnimal = app.state.workspace.selectedAnimal;
    const postPartumDays = calculatePostPartumDays(
      selectedAnimal && selectedAnimal.lastParturitionDate,
      app.dom.refs.visitDatetimeInput.value
    );

    app.dom.refs.postPartumDaysInput.value =
      postPartumDays !== "" ? `${postPartumDays} ${postPartumDays === 1 ? "giorno" : "giorni"}` : "N/D";
  }

  function getPreviousBodyConditionScore() {
    const selectedAnimal = app.state.workspace.selectedAnimal;
    const animalId = app.state.context.activeAnimalId || (selectedAnimal ? selectedAnimal.id : null);
    const visits = animalId ? app.state.workspace.visitsByAnimalId[animalId] || [] : [];

    for (let index = 0; index < visits.length; index += 1) {
      const visit = visits[index];

      if (visit && visit.bodyConditionScore !== null && visit.bodyConditionScore !== undefined) {
        return visit.bodyConditionScore;
      }
    }

    if (selectedAnimal && selectedAnimal.bodyConditionScore !== null && selectedAnimal.bodyConditionScore !== undefined) {
      return selectedAnimal.bodyConditionScore;
    }

    return "";
  }

  function getDefaultContextValues() {
    return {
      visitAt: app.utils.toLocalDateTimeInputValue(new Date()),
      visitPurpose: "follicular_monitoring",
      programType: "unknown",
      protocolName: "",
      operatorName: getDefaultOperatorName(),
      bodyConditionScore: getPreviousBodyConditionScore(),
      pregnancyStatus: "unknown",
      doppler: false,
    };
  }

  function clearUterusAdvancedInputs() {
    app.dom.refs.uterusEdemaInput.value = "";
    app.dom.refs.uterusTextureInput.value = "";
    app.dom.refs.pathologyFlagsInput.value = "";
    app.dom.refs.leftHornNotesInput.value = "";
    app.dom.refs.rightHornNotesInput.value = "";
  }

  function resetMeasurementState() {
    app.voice.cancel();
    app.state.structs = { L: [], R: [] };
    app.stateApi.clearPendingCL();
    app.ui.resetUterusControls();
    clearUterusAdvancedInputs();
    app.ui.resetLog();
    app.ui.resetTranscript();
    app.dom.refs.annotationField.value = "";
    app.dom.refs.clModal.close();
    app.canvas.closeCystModal();
    app.stateApi.selectFollicle(3, null);
    app.ui.refreshTray();
    app.canvas.drawAll();
  }

  function clearAttachmentInputs() {
    app.dom.refs.attachmentFileInput.value = "";
    app.dom.refs.attachmentLabelInput.value = "";
  }

  function clearProtocolEventInputs() {
    app.dom.refs.protocolEventTypeInput.value = "hormone";
    app.dom.refs.protocolEventNameInput.value = "";
    app.dom.refs.protocolEventNotesInput.value = "";
    app.dom.refs.protocolEventAtInput.value = app.dom.refs.visitDatetimeInput.value || app.utils.toLocalDateTimeInputValue(new Date());
    editorState.editingProtocolEventId = null;
    if (app.sessionGroups && app.dom.refs.protocolVolumeInput) {
      const refs = app.dom.refs;
      refs.protocolVolumeInput.value = "";
      refs.protocolVolumeCustomInput.value = "";
      refs.protocolVolumeDetailInput.value = "";
      refs.protocolVolumeCustomField.hidden = true;
      refs.addProtocolEventBtn.textContent = "Aggiungi evento";
    }
  }

  function clearPregnancyCheckInputs() {
    app.dom.refs.pregnancyCheckEnabledInput.checked = false;
    app.dom.refs.pregnancyCheckAtInput.value = app.dom.refs.visitDatetimeInput.value || app.utils.toLocalDateTimeInputValue(new Date());
    app.dom.refs.pregnancyDaysFromBreedingInput.value = "";
    app.dom.refs.pregnancyEmbryoCountInput.value = "";
    app.dom.refs.pregnancyHeartbeatInput.value = "";
    app.dom.refs.pregnancyViabilityInput.value = "";
    app.dom.refs.pregnancyCheckNotesInput.value = "";
    setPregnancyCheckEnabled(false);
  }

  function applyContextValues(contextValues) {
    app.dom.refs.visitDatetimeInput.value = contextValues.visitAt;
    app.dom.refs.visitPurposeInput.value = contextValues.visitPurpose;
    app.dom.refs.programTypeInput.value = contextValues.programType;
    app.dom.refs.protocolNameInput.value = contextValues.protocolName;
    app.dom.refs.operatorNameInput.value = contextValues.operatorName;
    app.dom.refs.visitBodyConditionScoreInput.value =
      contextValues.bodyConditionScore !== null && contextValues.bodyConditionScore !== undefined
        ? String(contextValues.bodyConditionScore)
        : "";
    app.dom.refs.pregnancyStatusInput.value = contextValues.pregnancyStatus;
    app.dom.refs.dopplerModeInput.checked = Boolean(contextValues.doppler);
    app.dom.refs.protocolEventAtInput.value = contextValues.visitAt;
    app.dom.refs.pregnancyCheckAtInput.value = contextValues.visitAt;
    updatePostPartumDaysDisplay();
  }

  function applyUterusBasicValue(param, value) {
    if (!value) {
      return;
    }

    const button = app.dom.refs.uterusGroups[param].querySelector(`[data-value="${value}"]`);

    if (button) {
      app.ui.setUterusValue(param, Number(value), button);
    }
  }

  async function createAttachmentDraftFromInputs() {
    const file = app.dom.refs.attachmentFileInput.files && app.dom.refs.attachmentFileInput.files[0];
    const label = app.dom.refs.attachmentLabelInput.value.trim();

    if (!file) {
      return null;
    }

    const url = await readFileAsDataUrl(file);
    const attachmentType = inferAttachmentType(file);
    const draftLabel = label || file.name || getAttachmentTypeLabel(attachmentType);

    return {
      id: app.domain.modelUtils.createId("att"),
      type: attachmentType,
      url,
      thumbnailUrl: attachmentType === "image" ? url : "",
      capturedAt: app.utils.localDateTimeInputToIso(app.dom.refs.visitDatetimeInput.value),
      label: draftLabel,
      notes: "",
      fileName: file.name || draftLabel,
      mimeType: file.type || "",
      sizeBytes: file.size || 0,
    };
  }

  function createProtocolEventDraftFromInputs() {
    const refs = app.dom.refs;
    const name = refs.protocolEventNameInput.value.trim();
    const notes = refs.protocolEventNotesInput.value.trim();
    const type = refs.protocolEventTypeInput.value;
    const previous = editorState.protocolEventDrafts.find(({id}) => id === editorState.editingProtocolEventId);
    let volumeFields = {};

    if (app.sessionGroups && refs.protocolVolumeInput) {
      const selection = refs.protocolVolumeInput.value;
      const raw = selection === "custom" ? refs.protocolVolumeCustomInput.value.trim() : selection;
      const volumeMl = raw === "" ? null : /^(?:\d+(?:[.,]\d+)?|[.,]\d+)$/.test(raw) ? Number(raw.replace(",", ".")) : NaN;
      if (selection && (!Number.isFinite(volumeMl) || volumeMl <= 0)) throw new Error("Inserisci un volume in mL maggiore di zero.");
      if (selection && !name) throw new Error("Indica il nome dell'evento prima di salvare il volume.");
      volumeFields = { volumeMl, administrationDetail: refs.protocolVolumeDetailInput.value.trim() };
    }

    if (!name && !notes && !volumeFields.administrationDetail && !previous) {
      return null;
    }

    return {
      ...previous,
      id: previous?.id || app.domain.modelUtils.createId("evt"),
      eventAt: previous && refs.protocolEventAtInput.value === app.utils.toLocalDateTimeInputValue(previous.eventAt)
        ? previous.eventAt : app.utils.localDateTimeInputToIso(refs.protocolEventAtInput.value),
      type,
      name: name || getEventTypeLabel(type),
      notes,
      ...volumeFields,
    };
  }

  function renderAttachmentDrafts() {
    const { attachmentDraftList } = app.dom.refs;

    if (!editorState.attachmentDrafts.length) {
      attachmentDraftList.innerHTML = createEmptyDraftState("Nessun allegato in coda per questa visita.");
      return;
    }

    attachmentDraftList.innerHTML = editorState.attachmentDrafts
      .map((draft, index) => {
        const previewText = draft.fileName
          ? `${draft.fileName}${draft.sizeBytes ? ` | ${(draft.sizeBytes / 1024).toFixed(1)} KB` : ""}`
          : "File allegato pronto";

        return (
          '<div class="draft-item">' +
          '<div class="draft-meta">' +
          `<strong>${draft.label || "Allegato visita"}</strong>` +
          `<span>${getAttachmentTypeLabel(draft.type)}</span>` +
          `<span class="draft-preview">${previewText}</span>` +
          "</div>" +
          `<button class="draft-remove-btn" type="button" data-draft-type="attachment" data-draft-index="${index}">Rimuovi</button>` +
          "</div>"
        );
      })
      .join("");
  }

  function renderProtocolEventDrafts() {
    const { protocolEventDraftList } = app.dom.refs;

    if (!editorState.protocolEventDrafts.length) {
      protocolEventDraftList.innerHTML = createEmptyDraftState("Nessun evento protocollo in coda.");
      return;
    }

    protocolEventDraftList.innerHTML = editorState.protocolEventDrafts
      .map((draft, index) => {
        const volume = app.sessionGroups && Number.isFinite(draft.volumeMl) ? ` | ${draft.volumeMl.toLocaleString("it-IT")} mL` : "";
        const specification = app.sessionGroups && draft.administrationDetail ? `<span>${escapeEventText(draft.administrationDetail)}</span>` : "";
        const edit = app.sessionGroups ? `<button class="secondary-btn" type="button" data-draft-edit="${index}">Modifica</button>` : "";
        return (
          '<div class="draft-item">' +
          '<div class="draft-meta">' +
          `<strong>${escapeEventText(draft.name || "Evento protocollo")}</strong>` +
          `<span>${escapeEventText(getEventTypeLabel(draft.type))} | ${escapeEventText(app.utils.formatShortDateTime(draft.eventAt))}${volume}</span>` +
          `<span>${escapeEventText(draft.notes || "Nessuna nota")}</span>${specification}` +
          "</div>" +
          edit +
          `<button class="draft-remove-btn" type="button" data-draft-type="event" data-draft-index="${index}">Rimuovi</button>` +
          "</div>"
        );
      })
      .join("");
  }

  async function addAttachmentDraft(options) {
    const settings = options || {};
    const drafts = editorState.attachmentDrafts;
    const draft = await createAttachmentDraftFromInputs();

    if (drafts !== editorState.attachmentDrafts) {
      return false;
    }

    if (!draft) {
      if (!settings.silentIfEmpty) {
        app.ui.toast("Seleziona prima un file locale da allegare", "warn");
      }
      return false;
    }

    editorState.attachmentDrafts.push(draft);
    clearAttachmentInputs();
    renderAttachmentDrafts();
    markEditorDirty();

    if (!settings.silent) {
      app.ui.toast("Allegato aggiunto alla visita");
    }

    return true;
  }

  function addProtocolEventDraft(options) {
    const settings = options || {};
    const draft = createProtocolEventDraftFromInputs();

    if (!draft) {
      if (!settings.silentIfEmpty) {
        app.ui.toast("Inserisci almeno nome o note evento", "warn");
      }
      return false;
    }

    const index = editorState.protocolEventDrafts.findIndex(({id}) => id === draft.id);
    if (index >= 0) {
      editorState.protocolEventDrafts[index] = draft;
    } else {
      editorState.protocolEventDrafts.push(draft);
    }
    clearProtocolEventInputs();
    renderProtocolEventDrafts();
    markEditorDirty();

    if (!settings.silent) {
      app.ui.toast(index >= 0 ? "Evento aggiornato" : "Evento protocollo aggiunto");
    }

    return true;
  }

  function editProtocolEventDraft(index) {
    const draft = editorState.protocolEventDrafts[index];
    if (!draft || !app.sessionGroups) return;
    const refs = app.dom.refs;
    const volume = Number.isFinite(draft.volumeMl) ? String(draft.volumeMl) : "";
    const isCustom = Boolean(volume) && !Array.from(refs.protocolVolumeInput.options).some(({value}) => value === volume);
    editorState.editingProtocolEventId = draft.id;
    refs.protocolEventAtInput.value = app.utils.toLocalDateTimeInputValue(draft.eventAt);
    refs.protocolEventTypeInput.value = draft.type;
    refs.protocolEventNameInput.value = draft.name;
    refs.protocolEventNotesInput.value = draft.notes;
    refs.protocolVolumeInput.value = isCustom ? "custom" : volume;
    refs.protocolVolumeCustomInput.value = isCustom ? volume : "";
    refs.protocolVolumeCustomField.hidden = !isCustom;
    refs.protocolVolumeDetailInput.value = draft.administrationDetail || "";
    refs.addProtocolEventBtn.textContent = "Aggiorna evento";
    refs.protocolEventNameInput.focus();
  }

  function setPregnancyCheckEnabled(enabled) {
    [
      app.dom.refs.pregnancyCheckAtInput,
      app.dom.refs.pregnancyDaysFromBreedingInput,
      app.dom.refs.pregnancyEmbryoCountInput,
      app.dom.refs.pregnancyHeartbeatInput,
      app.dom.refs.pregnancyViabilityInput,
      app.dom.refs.pregnancyCheckNotesInput,
    ].forEach((element) => {
      element.disabled = !enabled;
    });
  }

  function buildVisitPayload() {
    const selectedAnimal = app.state.workspace.selectedAnimal;
    const activeAnimalId = app.state.context.activeAnimalId || (selectedAnimal ? selectedAnimal.id : "");
    const editingVisit = editorState.editingVisit;
    const dateInput = app.dom.refs.visitDatetimeInput.value;
    const visitAt = editingVisit && (!dateInput || dateInput === app.utils.toLocalDateTimeInputValue(editingVisit.visitAt))
      ? editingVisit.visitAt
      : app.utils.localDateTimeInputToIso(dateInput);
    const leftCounts = app.session.getCountsForSide("L");
    const rightCounts = app.session.getCountsForSide("R");
    const totalCounts = app.session.getTotalCounts();
    const uterus = {
      tone: app.state.uterus.T,
      vascularization: app.state.uterus.V,
      luminalFluid: app.state.uterus.L,
      edemaScore: app.dom.refs.uterusEdemaInput.value ? Number(app.dom.refs.uterusEdemaInput.value) : null,
      textureScore: app.dom.refs.uterusTextureInput.value ? Number(app.dom.refs.uterusTextureInput.value) : null,
      leftHornNotes: app.dom.refs.leftHornNotesInput.value.trim(),
      rightHornNotes: app.dom.refs.rightHornNotesInput.value.trim(),
      pathologyFlags: parsePathologyFlags(app.dom.refs.pathologyFlagsInput.value),
    };
    const annotationText = app.dom.refs.annotationField.value.trim();
    const pregnancyStatus = app.dom.refs.pregnancyStatusInput.value || "unknown";
    const payload = {
      clinicId: app.data.activeClinicId,
      animalId: activeAnimalId,
      sessionId: editingVisit ? editingVisit.sessionId : (selectedAnimal ? selectedAnimal.sessionId : app.state.context.activeSessionId),
      sessionName: editingVisit ? editingVisit.sessionName : (selectedAnimal ? selectedAnimal.sessionName : (app.state.workspace.activeSession ? app.state.workspace.activeSession.name : "")),
      visitAt,
      visitPurpose: app.dom.refs.visitPurposeInput.value,
      operatorName: app.dom.refs.operatorNameInput.value.trim() || getDefaultOperatorName(),
      bodyConditionScore: app.dom.refs.visitBodyConditionScoreInput.value ? Number(app.dom.refs.visitBodyConditionScoreInput.value) : null,
      deviceId: "web_local_demo",
      species: selectedAnimal ? selectedAnimal.species : "ovine",
      notes: annotationText,
      annotationText,
      examMode: {
        bMode: true,
        doppler: app.dom.refs.dopplerModeInput.checked,
      },
      uterus,
      ovaries: {
        left: {
          counts: leftCounts,
          structures: buildStructures("L"),
        },
        right: {
          counts: rightCounts,
          structures: buildStructures("R"),
        },
        total: totalCounts,
      },
      summary: {
        headline: buildHeadline(totalCounts, pregnancyStatus),
        shortText: buildShortText(uterus),
        clinicalImpression: annotationText,
        pregnancyStatus,
      },
      protocolContext: {
        programType: app.dom.refs.programTypeInput.value,
        protocolName: app.dom.refs.protocolNameInput.value.trim(),
        cycleDay: null,
        daysFromEstrus: null,
        daysFromAI: null,
        daysFromET: null,
      },
      research: {
        studyId: null,
        cohort: null,
        season: "unknown",
        samplingPoint: null,
      },
      extensions: {
        ...(editingVisit ? editingVisit.extensions : {}),
        editorLog: app.state.logRows.slice(),
        mode: editingVisit ? "edit" : "new",
      },
      updatedBy: "demo_user",
      syncStatus: "synced",
    };

    if (editingVisit) {
      payload.id = editingVisit.id;
      payload.createdAt = editingVisit.createdAt;
    }

    return payload;
  }

  function buildPregnancyCheckPayload() {
    if (!app.dom.refs.pregnancyCheckEnabledInput.checked) {
      return null;
    }

    const status = app.dom.refs.pregnancyStatusInput.value || "unknown";
    const daysFromBreeding = app.dom.refs.pregnancyDaysFromBreedingInput.value;
    const embryoCount = app.dom.refs.pregnancyEmbryoCountInput.value;
    const heartbeatValue = app.dom.refs.pregnancyHeartbeatInput.value;
    const viability = app.dom.refs.pregnancyViabilityInput.value.trim();
    const notes = app.dom.refs.pregnancyCheckNotesInput.value.trim();

    if (!daysFromBreeding && !embryoCount && !heartbeatValue && !viability && !notes && status === "unknown") {
      return null;
    }

    return {
      checkAt: app.utils.localDateTimeInputToIso(app.dom.refs.pregnancyCheckAtInput.value),
      method: "ultrasound",
      daysFromBreeding: daysFromBreeding ? Number(daysFromBreeding) : null,
      pregnancyStatus: status,
      embryoCount: embryoCount ? Number(embryoCount) : null,
      heartbeatDetected: heartbeatValue === "" ? null : heartbeatValue === "true",
      fetalViability: viability,
      crlMm: null,
      estimatedGestationalAgeDays: null,
      notes,
    };
  }

  function hasMeaningfulVisitData(payload, attachments, protocolEvents, pregnancyCheck) {
    const uterus = payload.uterus || {};
    const leftStructures = payload.ovaries.left.structures || [];
    const rightStructures = payload.ovaries.right.structures || [];

    return Boolean(
      leftStructures.length ||
        rightStructures.length ||
        attachments.length ||
        protocolEvents.length ||
        pregnancyCheck ||
        payload.annotationText ||
        payload.notes ||
        uterus.tone ||
        uterus.vascularization ||
        uterus.luminalFluid ||
        uterus.edemaScore ||
        uterus.textureScore ||
        uterus.pathologyFlags.length ||
        uterus.leftHornNotes ||
        uterus.rightHornNotes
    );
  }

  async function confirmVisitOnSameDay(animalId, visitAt, pendingVisitId) {
    const visitDay = app.utils.toLocalDateTimeInputValue(visitAt).slice(0, 10);
    const visits = await app.data.repository.listAnimalVisits(app.data.activeClinicId, animalId);
    const alreadyVisited = visits.some((visit) =>
      visit.id !== pendingVisitId && visit.visitAt && app.utils.toLocalDateTimeInputValue(visit.visitAt).slice(0, 10) === visitDay
    );

    if (!alreadyVisited) {
      return true;
    }

    const animal = app.state.workspace.selectedAnimal;
    const subject = animal ? `L'animale ${animal.animalCode}` : "Questo animale";
    return app.ui.confirmAction({
      title: "Animale gi\u00e0 visitato",
      message: `${subject} ha gi\u00e0 un'ecografia registrata il ${app.utils.formatLongDate(visitAt)}. Vuoi salvare una nuova visita per la stessa giornata?`,
      confirmLabel: "Salva nuova visita",
    });
  }

  function summarizeEditorStructures(structures) {
    const summary = {
      totalFollicles: 0,
      smallFollicles: 0,
      mediumFollicles: 0,
      largeFollicles: 0,
      ovulations: 0,
      corporaLutea: 0,
      cysts: 0,
    };

    (structures || []).forEach((structure) => {
      if (structure.type === "fol") {
        const size = Number(structure.size) || 0;

        summary.totalFollicles += 1;

        if (size < 3) {
          summary.smallFollicles += 1;
        } else if (size <= 5) {
          summary.mediumFollicles += 1;
        } else {
          summary.largeFollicles += 1;
        }

        return;
      }

      if (structure.type === "ov") {
        summary.ovulations += 1;
        return;
      }

      if (structure.type === "cl") {
        summary.corporaLutea += 1;
        return;
      }

      if (structure.type === "cyst") {
        summary.cysts += 1;
      }
    });

    return summary;
  }

  function createSyntheticImportedStructure(side, type, index, size, clSurf) {
    const canvas = app.dom.refs.canvases[side];
    const centerX = canvas.width / 2;
    const centerY = canvas.height / 2;
    const baseRadiusX = canvas.width * 0.42;
    const baseRadiusY = canvas.height * 0.4;
    const hours = [12, 2, 4, 6, 8, 10, 1, 3, 5, 7, 9, 11];
    const radiusFactors = [0.22, 0.34, 0.46];
    const clockHour = hours[index % hours.length];
    const ring = Math.floor(index / hours.length);
    const factor = radiusFactors[Math.min(ring, radiusFactors.length - 1)];
    const angle = (clockHour / 12) * Math.PI * 2 - Math.PI / 2;

    return {
      type,
      size: size || null,
      clSurf: clSurf || null,
      x: app.utils.clamp(centerX + baseRadiusX * factor * Math.cos(angle), 18, canvas.width - 18),
      y: app.utils.clamp(centerY + baseRadiusY * factor * Math.sin(angle), 18, canvas.height - 18),
      clockHour,
      source: "import",
    };
  }

  function representativeFollicleSize(category, sideCounts, categoryIndex) {
    if (category === "small") {
      return 2.5;
    }

    if (category === "medium") {
      return 4;
    }

    const largest = Number(sideCounts.largestFollicleMm) || 6;

    if (categoryIndex === 0) {
      return largest;
    }

    return Math.max(5.5, largest - 0.5);
  }

  function buildImportedSideStructures(side, sideRecord) {
    const sideCounts = (sideRecord && sideRecord.counts) || {};
    const rawStructures = (sideRecord && sideRecord.structures) || [];
    const editorStructures = rawStructures.map((structure) => {
      const position = toCanvasPosition(side, structure);
      const editorType = mapDomainTypeToEditor(structure.type);

      return {
        type: editorType,
        size: structure.sizeMm ?? (editorType === "cyst" && !app.sessionGroups ? 6 : null),
        clSurf: structure.clAreaMm2,
        clCavityAreaMm2: structure.clCavityAreaMm2,
        clNetAreaMm2: structure.clNetAreaMm2,
        isCavitary: structure.isCavitary,
        x: position.x,
        y: position.y,
        clockHour: structure.clockHour || null,
        source: "import",
      };
    });
    const current = summarizeEditorStructures(editorStructures);

    function pushMissing(type, count, factory) {
      for (let index = 0; index < count; index += 1) {
        editorStructures.push(factory(index, editorStructures.length));
      }
    }

    const missingSmall = Math.max(0, (sideCounts.smallFollicles || 0) - current.smallFollicles);
    const missingMedium = Math.max(0, (sideCounts.mediumFollicles || 0) - current.mediumFollicles);
    const missingLarge = Math.max(0, (sideCounts.largeFollicles || 0) - current.largeFollicles);

    pushMissing("fol", missingSmall, (categoryIndex, globalIndex) => {
      return createSyntheticImportedStructure(side, "fol", globalIndex, representativeFollicleSize("small", sideCounts, categoryIndex), null);
    });

    pushMissing("fol", missingMedium, (categoryIndex, globalIndex) => {
      return createSyntheticImportedStructure(side, "fol", globalIndex, representativeFollicleSize("medium", sideCounts, categoryIndex), null);
    });

    pushMissing("fol", missingLarge, (categoryIndex, globalIndex) => {
      return createSyntheticImportedStructure(side, "fol", globalIndex, representativeFollicleSize("large", sideCounts, categoryIndex), null);
    });

    const afterFollicles = summarizeEditorStructures(editorStructures);
    const targetTotalFollicles = Number(sideCounts.totalFollicles) || 0;
    const remainingFollicles = Math.max(0, targetTotalFollicles - afterFollicles.totalFollicles);

    pushMissing("fol", remainingFollicles, (_, globalIndex) => {
      return createSyntheticImportedStructure(side, "fol", globalIndex, 4, null);
    });

    const afterTotal = summarizeEditorStructures(editorStructures);

    pushMissing("ov", Math.max(0, (sideCounts.ovulations || 0) - afterTotal.ovulations), (_, globalIndex) => {
      return createSyntheticImportedStructure(side, "ov", globalIndex, null, null);
    });

    pushMissing("cl", Math.max(0, (sideCounts.corporaLutea || 0) - afterTotal.corporaLutea), (_, globalIndex) => {
      return createSyntheticImportedStructure(side, "cl", globalIndex, null, null);
    });

    pushMissing("cyst", Math.max(0, (sideCounts.cysts || 0) - afterTotal.cysts), (_, globalIndex) => {
      return createSyntheticImportedStructure(side, "cyst", globalIndex, app.sessionGroups ? null : 8, null);
    });

    return editorStructures;
  }

  function populateStructuresFromVisit(visit) {
    const nextStructures = { L: [], R: [] };

    ["left", "right"].forEach((sideKey) => {
      const side = sideKey === "left" ? "L" : "R";
      nextStructures[side] = buildImportedSideStructures(side, visit.ovaries[sideKey] || {});
    });

    app.state.structs = nextStructures;
  }

  function loadVisitIntoEditor(visit) {
    editorState.pendingVisitId = null;
    editorState.pendingPregnancyCheckId = null;
    resetMeasurementState();
    applyContextValues({
      visitAt: app.utils.toLocalDateTimeInputValue(visit.visitAt),
      visitPurpose: visit.visitPurpose || "follicular_monitoring",
      programType: (visit.protocolContext && visit.protocolContext.programType) || "unknown",
      protocolName: (visit.protocolContext && visit.protocolContext.protocolName) || "",
      operatorName: visit.operatorName || getDefaultOperatorName(),
      bodyConditionScore:
        visit.bodyConditionScore !== null && visit.bodyConditionScore !== undefined ? visit.bodyConditionScore : "",
      pregnancyStatus: (visit.summary && visit.summary.pregnancyStatus) || "unknown",
      doppler: Boolean(visit.examMode && visit.examMode.doppler),
    });

    applyUterusBasicValue("T", visit.uterus.tone);
    applyUterusBasicValue("V", visit.uterus.vascularization);
    applyUterusBasicValue("L", visit.uterus.luminalFluid);
    app.dom.refs.uterusEdemaInput.value = visit.uterus.edemaScore || "";
    app.dom.refs.uterusTextureInput.value = visit.uterus.textureScore || "";
    app.dom.refs.pathologyFlagsInput.value = (visit.uterus.pathologyFlags || []).join(", ");
    app.dom.refs.leftHornNotesInput.value = visit.uterus.leftHornNotes || "";
    app.dom.refs.rightHornNotesInput.value = visit.uterus.rightHornNotes || "";
    app.dom.refs.annotationField.value = visit.annotationText || visit.notes || "";

    editorState.attachmentDrafts = (visit.attachments || []).map((attachment) => {
      return {
        id: attachment.id,
        type: attachment.type,
        url: attachment.url,
        thumbnailUrl: attachment.thumbnailUrl,
        capturedAt: attachment.capturedAt,
        label: attachment.label,
        notes: attachment.notes || "",
        fileName: attachment.label || attachment.type || "allegato",
      };
    });

    editorState.protocolEventDrafts = (visit.events || []).map((eventRecord) => {
      return {
        ...eventRecord,
        id: eventRecord.id,
        eventAt: eventRecord.eventAt,
        type: eventRecord.type,
        name: eventRecord.name,
        notes: eventRecord.notes || "",
        dose: eventRecord.dose || "",
        unit: eventRecord.unit || "",
        route: eventRecord.route || "",
      };
    });

    clearAttachmentInputs();
    clearProtocolEventInputs();
    clearPregnancyCheckInputs();
    populateStructuresFromVisit(visit);
    app.canvas.drawAll();
    renderAttachmentDrafts();
    renderProtocolEventDrafts();
    setEditingVisit(visit);
    setEditorDirty(false);
  }

  app.visitEditor = {
    init() {
      this.bindEvents();
      this.resetEditor();
    },

    markDirty() {
      markEditorDirty();
    },

    isEditingVisit(visitId) {
      return Boolean(editorState.editingVisit && editorState.editingVisit.id === visitId);
    },

    async confirmLeave({ discardOnly = false } = {}) {
      if (leaveDialogPending || editorState.saving) {
        return false;
      }

      if (!editorState.dirty) {
        return true;
      }

      const refs = app.dom.refs;
      const dialog = refs.unsavedVisitDialog;
      refs.unsavedVisitMessage.textContent = discardOnly
        ? "La visita aperta fa parte dei dati da eliminare. Per proseguire, scarta le modifiche non salvate."
        : "Ci sono modifiche non salvate nell'ecografia corrente. Vuoi salvarle prima di continuare?";
      refs.unsavedVisitStatus.textContent = "";
      refs.saveAndLeaveVisitBtn.hidden = discardOnly;
      refs.saveAndLeaveVisitBtn.textContent = editorState.editingVisit
        ? "Aggiorna visita e continua"
        : "Salva nuova visita e continua";
      dialog.returnValue = "";
      leaveDialogPending = true;

      return new Promise((resolve) => {
        dialog.addEventListener("close", () => {
          leaveDialogPending = false;
          resolve(dialog.returnValue === "saved" || dialog.returnValue === "discard");
        }, { once: true });
        dialog.showModal();
      });
    },

    updatePostPartumDaysDisplay,
    refreshOvarySwapButton,

    bindEvents() {
      const refs = app.dom.refs;
      getSaveVisitButtons().forEach((button) => {
        button.addEventListener("click", () => this.saveCurrentVisit());
      });
      refs.unsavedVisitDialog.addEventListener("cancel", (event) => {
        if (editorState.saving) {
          event.preventDefault();
        }
      });
      refs.saveAndLeaveVisitBtn.addEventListener("click", async () => {
        setLeaveDialogBusy(true);
        refs.unsavedVisitStatus.textContent = "Salvataggio in corso...";
        try {
          const saved = await this.saveCurrentVisit({
            onError: (message) => { refs.unsavedVisitStatus.textContent = message; },
          });

          if (saved) {
            refs.unsavedVisitDialog.close("saved");
          }
        } finally {
          setLeaveDialogBusy(false);
          if (refs.unsavedVisitDialog.open) {
            refs.saveAndLeaveVisitBtn.focus();
          }
        }
      });
      app.dom.refs.swapOvarySidesBtn.addEventListener("click", swapOvarySides);

      const dirtySelector =
        "input, select, textarea, button.uparam-btn, button.draft-remove-btn, #pregnancyCheckEnabledInput";
      const editorRoot = document.querySelector(".editor-focus-section");

      if (editorRoot) {
        editorRoot.addEventListener("input", (event) => {
          if (event.target.closest(dirtySelector)) {
            markEditorDirty();
          }
        });
        editorRoot.addEventListener("change", (event) => {
          if (event.target.closest(dirtySelector)) {
            markEditorDirty();
          }
        });
        editorRoot.addEventListener("click", (event) => {
          if (event.target.closest("button.uparam-btn")) {
            markEditorDirty();
          }
        });
      }

      app.dom.refs.resetVisitEditorBtn.addEventListener("click", async () => {
        const preserveCurrentEdit = Boolean(editorState.editingVisit);
        if (!(await this.confirmLeave())) {
          return;
        }
        this.resetEditor({ preserveCurrentEdit });
        app.ui.toast(preserveCurrentEdit ? "Editor ripristinato: puoi aggiornare la visita corrente" : "Editor visita ripristinato");
      });

      app.dom.refs.newVisitFromScratchBtn.addEventListener("click", async () => {
        if (!(await this.confirmLeave())) {
          return;
        }
        this.resetEditor();
        app.ui.toast("Editor pronto per una nuova visita");
      });

      app.dom.refs.addAttachmentBtn.addEventListener("click", async () => {
        try {
          await addAttachmentDraft();
        } catch (error) {
          console.error(error);
          app.ui.toast("Errore durante il caricamento del file allegato", "warn");
        }
      });

      app.dom.refs.attachmentFileInput.addEventListener("change", () => {
        const file = app.dom.refs.attachmentFileInput.files && app.dom.refs.attachmentFileInput.files[0];

        if (file && !app.dom.refs.attachmentLabelInput.value.trim()) {
          app.dom.refs.attachmentLabelInput.value = file.name || "";
        }
      });

      app.dom.refs.attachmentDraftList.addEventListener("click", (event) => {
        const button = event.target.closest("[data-draft-type='attachment']");

        if (!button) {
          return;
        }

        editorState.attachmentDrafts.splice(Number(button.dataset.draftIndex), 1);
        renderAttachmentDrafts();
        markEditorDirty();
      });

      app.dom.refs.addProtocolEventBtn.addEventListener("click", () => {
        try {
          addProtocolEventDraft();
        } catch (error) {
          app.ui.toast(error.message, "warn");
        }
      });

      const { protocolVolumeField, protocolVolumeDetailField, protocolVolumeCustomField, protocolVolumeInput } = app.dom.refs;
      if (app.sessionGroups && protocolVolumeInput) {
        protocolVolumeField.hidden = false;
        protocolVolumeDetailField.hidden = false;
        protocolVolumeInput.addEventListener("change", () => {
          protocolVolumeCustomField.hidden = protocolVolumeInput.value !== "custom";
        });
      }

      app.dom.refs.protocolEventDraftList.addEventListener("click", (event) => {
        const edit = event.target.closest("[data-draft-edit]");
        if (edit) {
          editProtocolEventDraft(Number(edit.dataset.draftEdit));
          return;
        }
        const button = event.target.closest("[data-draft-type='event']");

        if (!button) {
          return;
        }

        const [removed] = editorState.protocolEventDrafts.splice(Number(button.dataset.draftIndex), 1);
        if (removed?.id === editorState.editingProtocolEventId) clearProtocolEventInputs();
        renderProtocolEventDrafts();
        markEditorDirty();
      });

      app.dom.refs.pregnancyCheckEnabledInput.addEventListener("change", (event) => {
        setPregnancyCheckEnabled(event.target.checked);
      });

      app.dom.refs.visitDatetimeInput.addEventListener("change", () => {
        const visitAt = app.dom.refs.visitDatetimeInput.value;

        if (!app.dom.refs.protocolEventAtInput.value) {
          app.dom.refs.protocolEventAtInput.value = visitAt;
        }

        if (!app.dom.refs.pregnancyCheckAtInput.value) {
          app.dom.refs.pregnancyCheckAtInput.value = visitAt;
        }

        updatePostPartumDaysDisplay();
      });
    },

    resetEditor(options) {
      const settings = options || {};
      const defaults = getDefaultContextValues();
      const editingVisit = settings.preserveCurrentEdit ? editorState.editingVisit : null;
      if (editingVisit) {
        defaults.visitAt = app.utils.toLocalDateTimeInputValue(editingVisit.visitAt);
      }
      const preservedValues = settings.preserveContext
        ? {
            visitAt: defaults.visitAt,
            visitPurpose: app.dom.refs.visitPurposeInput.value || defaults.visitPurpose,
            programType: app.dom.refs.programTypeInput.value || defaults.programType,
            protocolName: app.dom.refs.protocolNameInput.value,
            operatorName: app.dom.refs.operatorNameInput.value || defaults.operatorName,
            bodyConditionScore: app.dom.refs.visitBodyConditionScoreInput.value || defaults.bodyConditionScore,
            pregnancyStatus: "unknown",
            doppler: false,
          }
        : defaults;

      editorState.attachmentDrafts = [];
      editorState.protocolEventDrafts = [];
      editorState.pendingVisitId = null;
      editorState.pendingPregnancyCheckId = null;
      resetMeasurementState();
      applyContextValues(preservedValues);
      clearAttachmentInputs();
      clearProtocolEventInputs();
      clearPregnancyCheckInputs();
      renderAttachmentDrafts();
      renderProtocolEventDrafts();
      setEditingVisit(editingVisit);
      setEditorDirty(Boolean(editingVisit));
    },

    async editVisit(visitId) {
      const animalId = app.state.context.activeAnimalId;
      if (app.workspace.isDeletingAnimal(animalId) || !(await this.confirmLeave())) {
        return false;
      }

      try {
        await app.workspace.selectVisit(visitId);
        const visit = app.state.workspace.selectedVisit;

        if (!visit || visit.id !== visitId || app.state.context.activeAnimalId !== animalId) {
          app.ui.toast("Visita non disponibile per la modifica", "warn");
          return false;
        }

        app.workspace.clearVisitReference();
        loadVisitIntoEditor(visit);
        app.navigation.show("operational");
        app.dom.refs.newVisitFromScratchBtn.scrollIntoView({ block: "center" });
        app.ui.toast("Visita aperta in modifica");
        return true;
      } catch (error) {
        console.error(error);
        app.ui.toast("Errore durante l'apertura della visita in modifica", "warn");
        return false;
      }
    },

    async saveCurrentVisit({ onError } = {}) {
      function fail(message) {
        if (onError) {
          onError(message);
        } else {
          app.ui.toast(message, "warn");
        }
        return false;
      }

      if (editorState.saving) {
        return false;
      }

      const animalId =
        app.state.context.activeAnimalId ||
        (app.state.workspace.selectedAnimal ? app.state.workspace.selectedAnimal.id : null);

      if (!animalId) {
        return fail("Seleziona prima un animale dal pannello sinistro");
      }

      if (app.workspace.isDeletingAnimal(animalId)) {
        return fail("Attendi la fine dell'eliminazione dell'animale");
      }

      if (!app.state.context.activeAnimalId) {
        app.state.context.activeAnimalId = animalId;
      }

      const isEditing = Boolean(editorState.editingVisit);

      if (isEditing && !editorState.dirty) {
        app.ui.toast("La visita corrente e gia salvata");
        updateSaveVisitButtonLabel();
        return true;
      }

      editorState.saving = true;
      updateSaveVisitButtonLabel();
      refreshOvarySwapButton();

      try {
        try {
          await addAttachmentDraft({ silent: true, silentIfEmpty: true });
        } catch (error) {
          console.error(error);
          return fail("Errore durante il caricamento del file allegato");
        }

        try {
          addProtocolEventDraft({ silent: true, silentIfEmpty: true });
        } catch (error) {
          return fail(error.message);
        }

        const payload = buildVisitPayload();
        const attachments = editorState.attachmentDrafts.slice();
        const protocolEvents = editorState.protocolEventDrafts.slice();
        const pregnancyCheck = buildPregnancyCheckPayload();

        if (!isEditing && !hasMeaningfulVisitData(payload, attachments, protocolEvents, pregnancyCheck)) {
          return fail("Inserisci almeno una struttura, un parametro uterino, una nota, un allegato o un evento");
        }

        const savedRevision = editorState.revision;
        const changedDuringSave = "Ci sono nuove modifiche non salvate. Salva di nuovo per proseguire.";
        if (!isEditing && !(await confirmVisitOnSameDay(animalId, payload.visitAt, editorState.pendingVisitId))) {
          if (onError) {
            onError("Nuova visita non salvata. La bozza resta aperta.");
          }
          return false;
        }

        if (editorState.revision !== savedRevision) {
          return fail(changedDuringSave);
        }

        if (!payload.id) {
          editorState.pendingVisitId = editorState.pendingVisitId || app.domain.modelUtils.createId("visit");
          payload.id = editorState.pendingVisitId;
        }

        const savedVisit = await app.data.repository.saveVisit(app.data.activeClinicId, animalId, payload);
        // A retry after an attachment or refresh error must update the same visit.
        setEditingVisit(savedVisit);
        editorState.pendingVisitId = null;

        if (isEditing && typeof app.data.repository.replaceVisitAttachments === "function") {
          await app.data.repository.replaceVisitAttachments(app.data.activeClinicId, animalId, savedVisit.id, attachments);
        } else if (typeof app.data.repository.saveVisitAttachment === "function") {
          for (let index = 0; index < attachments.length; index += 1) {
            await app.data.repository.saveVisitAttachment(app.data.activeClinicId, animalId, savedVisit.id, attachments[index]);
          }
        }

        if (isEditing && typeof app.data.repository.replaceProtocolEvents === "function") {
          await app.data.repository.replaceProtocolEvents(app.data.activeClinicId, animalId, savedVisit.id, protocolEvents);
        } else if (typeof app.data.repository.saveProtocolEvent === "function") {
          for (let index = 0; index < protocolEvents.length; index += 1) {
            await app.data.repository.saveProtocolEvent(app.data.activeClinicId, animalId, savedVisit.id, protocolEvents[index]);
          }
        }

        if (pregnancyCheck && typeof app.data.repository.savePregnancyCheck === "function") {
          editorState.pendingPregnancyCheckId = editorState.pendingPregnancyCheckId || app.domain.modelUtils.createId("preg");
          pregnancyCheck.id = editorState.pendingPregnancyCheckId;
          await app.data.repository.savePregnancyCheck(app.data.activeClinicId, animalId, pregnancyCheck);
        }

        await app.workspace.loadSessions();
        app.workspace.renderSessionControls();
        app.workspace.renderCurrentSession();
        await app.workspace.refreshAnimals(animalId);
        await app.workspace.selectVisit(savedVisit.id);

        if (editorState.revision !== savedRevision) {
          return fail(changedDuringSave);
        }
        editorState.pendingPregnancyCheckId = null;
        setEditorDirty(false);

        const syncState =
          app.data && app.data.repository && typeof app.data.repository.getSyncState === "function"
            ? app.data.repository.getSyncState()
            : null;
        const hasPendingSync = syncState && syncState.pendingCount > 0;

        if (isEditing) {
          app.ui.toast(hasPendingSync ? "Visita aggiornata in locale, da sincronizzare" : "Visita aggiornata", hasPendingSync ? "gold" : undefined);
        } else {
          app.ui.toast(
            hasPendingSync ? "Visita salvata in locale, da sincronizzare" : "Visita salvata",
            hasPendingSync ? "gold" : undefined
          );
        }
        return true;
      } catch (error) {
        console.error(error);
        setEditorDirty(true);
        return fail("Salvataggio non riuscito. Non chiudere la scheda: la visita resta aperta con le tue modifiche.");
      } finally {
        editorState.saving = false;
        updateSaveVisitButtonLabel();
        refreshOvarySwapButton();
      }
    },
  };
})();
