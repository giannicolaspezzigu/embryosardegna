(function () {
  const app = (window.EmbryoApp = window.EmbryoApp || {});

  function sideColor(side) {
    return side === "L" ? "#00e0a0" : "#4db8ff";
  }

  function drawDeleteMarker(ctx, x, y) {
    ctx.fillStyle = "#ff6b6b";
    ctx.font = "11px sans-serif";
    ctx.fillText("x", x, y);
  }

  function markEditorDirty() {
    if (app.visitEditor && typeof app.visitEditor.markDirty === "function") {
      app.visitEditor.markDirty();
    }
  }

  const clAreaFormatter = new Intl.NumberFormat("it-IT", { maximumFractionDigits: 6, useGrouping: false });
  let pendingCyst = null;

  function parseCLArea(value) {
    const text = value.trim();

    if (!text) {
      return null;
    }

    return /^(?:\d+(?:[.,]\d+)?|[.,]\d+)$/.test(text) ? Number(text.replace(",", ".")) : NaN;
  }

  app.canvas = {
    init() {
      const { canvases, clModal, clAreaForm, skipClBtn } = app.dom.refs;

      Object.keys(canvases).forEach((side) => {
        const canvas = canvases[side];

        canvas.addEventListener("click", (event) => this.handleSelection(side, event));
        canvas.addEventListener("touchend", (event) => this.handleSelection(side, event));
        canvas.addEventListener("dragover", (event) => event.preventDefault());
        canvas.addEventListener("drop", (event) => this.handleDrop(side, event));
      });

      clAreaForm.addEventListener("input", () => this.updateCLMeasurements());
      clAreaForm.addEventListener("submit", (event) => {
        event.preventDefault();
        this.confirmCL();
      });
      clModal.addEventListener("cancel", (event) => {
        event.preventDefault();
        this.closeCLModal();
      });
      skipClBtn.addEventListener("click", () => this.skipCL());

      const { cystModal, cystSizeForm, cystSizeInput, cystSizeError, skipCystSizeBtn } = app.dom.refs;
      if (app.sessionGroups && cystModal) {
        cystSizeForm.addEventListener("submit", (event) => {
          event.preventDefault();
          const size = parseCLArea(cystSizeInput.value);
          if (!Number.isFinite(size) || size <= 0) {
            cystSizeError.textContent = "Inserisci un diametro maggiore di zero.";
            cystSizeInput.setAttribute("aria-invalid", "true");
            cystSizeInput.focus();
            return;
          }
          this.addPendingCyst(size);
        });
        cystSizeInput.addEventListener("input", () => {
          cystSizeError.textContent = "";
          cystSizeInput.removeAttribute("aria-invalid");
        });
        skipCystSizeBtn.addEventListener("click", () => this.addPendingCyst(null));
        cystModal.addEventListener("close", () => { if (!cystModal.open) pendingCyst = null; });
      }

      this.drawAll();
    },

    drawAll() {
      this.drawSide("L");
      this.drawSide("R");
    },

    drawSide(side) {
      const canvas = app.dom.refs.canvases[side];
      const ctx = app.dom.refs.contexts[side];
      const width = canvas.width;
      const height = canvas.height;
      const centerX = width / 2;
      const centerY = height / 2;
      const radiusX = width * 0.42;
      const radiusY = height * 0.4;
      const color = sideColor(side);

      ctx.clearRect(0, 0, width, height);

      const glow = ctx.createRadialGradient(centerX, centerY, 0, centerX, centerY, radiusX);
      glow.addColorStop(0, side === "L" ? "rgba(0,224,160,0.07)" : "rgba(77,184,255,0.07)");
      glow.addColorStop(1, "transparent");

      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.ellipse(centerX, centerY, radiusX, radiusY, 0, 0, Math.PI * 2);
      ctx.fill();

      ctx.strokeStyle = color;
      ctx.lineWidth = 2;
      ctx.setLineDash([]);
      ctx.beginPath();
      ctx.ellipse(centerX, centerY, radiusX, radiusY, 0, 0, Math.PI * 2);
      ctx.stroke();

      [12, 3, 6, 9].forEach((hour) => {
        const angle = (hour / 12) * Math.PI * 2 - Math.PI / 2;

        ctx.globalAlpha = 0.28;
        ctx.fillStyle = color;
        ctx.font = "8px DM Mono, monospace";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(hour, centerX + (radiusX + 13) * Math.cos(angle), centerY + (radiusY + 13) * Math.sin(angle));
        ctx.globalAlpha = 1;
      });

      app.state.structs[side].forEach((structure) => {
        if (structure.type === "fol") {
          const radius = Math.max(5, structure.size * 3.5);

          ctx.beginPath();
          ctx.arc(structure.x, structure.y, radius, 0, Math.PI * 2);
          ctx.fillStyle = side === "L" ? "rgba(0,224,160,0.16)" : "rgba(77,184,255,0.16)";
          ctx.fill();

          ctx.strokeStyle = color;
          ctx.lineWidth = 1.5;
          ctx.stroke();

          ctx.fillStyle = color;
          ctx.font = `bold ${Math.max(8, radius * 0.62)}px DM Mono, monospace`;
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.fillText(structure.size, structure.x, structure.y);

          drawDeleteMarker(ctx, structure.x + radius - 1, structure.y - radius + 2);
          return;
        }

        if (structure.type === "cyst") {
          const radius = Math.max(10, (structure.size || 6) * 3.2);

          ctx.beginPath();
          ctx.arc(structure.x, structure.y, radius, 0, Math.PI * 2);
          ctx.fillStyle = "rgba(255, 144, 66, 0.08)";
          ctx.fill();

          ctx.strokeStyle = "#ff9042";
          ctx.lineWidth = 2;
          ctx.setLineDash([6, 4]);
          ctx.stroke();
          ctx.setLineDash([]);

          ctx.fillStyle = "#ff9042";
          ctx.font = "bold 9px DM Mono, monospace";
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.fillText("CY", structure.x, structure.y);

          if (structure.size) {
            ctx.font = "8px DM Mono, monospace";
            ctx.fillText(`${structure.size}mm`, structure.x, structure.y + radius + 8);
          }

          drawDeleteMarker(ctx, structure.x + radius - 1, structure.y - radius + 2);
          return;
        }

        if (structure.type === "ov") {
          const radius = 14;

          ctx.strokeStyle = "#ff6b6b";
          ctx.lineWidth = 2.5;

          ctx.beginPath();
          ctx.moveTo(structure.x - radius, structure.y);
          ctx.lineTo(structure.x + radius, structure.y);
          ctx.stroke();

          ctx.beginPath();
          ctx.moveTo(structure.x, structure.y - radius);
          ctx.lineTo(structure.x, structure.y + radius);
          ctx.stroke();

          ctx.beginPath();
          ctx.moveTo(structure.x - radius * 0.7, structure.y - radius * 0.7);
          ctx.lineTo(structure.x + radius * 0.7, structure.y + radius * 0.7);
          ctx.stroke();

          ctx.beginPath();
          ctx.moveTo(structure.x + radius * 0.7, structure.y - radius * 0.7);
          ctx.lineTo(structure.x - radius * 0.7, structure.y + radius * 0.7);
          ctx.stroke();

          ctx.fillStyle = "rgba(255,107,107,0.12)";
          ctx.beginPath();
          ctx.arc(structure.x, structure.y, radius, 0, Math.PI * 2);
          ctx.fill();

          ctx.fillStyle = "#ff6b6b";
          ctx.font = "bold 9px DM Mono, monospace";
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.fillText("OV", structure.x, structure.y + radius + 8);

          drawDeleteMarker(ctx, structure.x + radius, structure.y - radius + 2);
          return;
        }

        const radius = 16;

        ctx.beginPath();
        ctx.arc(structure.x, structure.y, radius, 0, Math.PI * 2);
        ctx.fillStyle = "rgba(245,197,24,0.22)";
        ctx.fill();

        ctx.strokeStyle = "#f5c518";
        ctx.lineWidth = 2.5;
        ctx.stroke();

        ctx.fillStyle = "#f5c518";
        ctx.font = "bold 9px DM Mono, monospace";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText("CL", structure.x, structure.y);

        if (structure.clSurf) {
          ctx.font = "8px DM Mono, monospace";
          ctx.fillText(`${structure.clSurf}mm2`, structure.x, structure.y + radius + 8);
        }

        drawDeleteMarker(ctx, structure.x + radius, structure.y - radius + 2);
      });

      app.ui.renderOvarySummary(side);
      app.ui.renderStats();
      app.visitEditor.refreshOvarySwapButton();
    },

    handleSelection(side, event) {
      event.preventDefault();

      const canvas = app.dom.refs.canvases[side];
      const position = app.utils.canvasPosition(canvas, event);
      const removed = app.session.removeStructureAt(side, position);

      if (removed) {
        this.drawSide(side);
        markEditorDirty();
        app.ui.toast("Struttura rimossa");
        return;
      }

      if (!app.utils.isInsideOvary(canvas, position.x, position.y)) {
        app.ui.toast("Tocca dentro l'ovaio", "warn");
        return;
      }

      if (app.state.selection.type === "fol") {
        const size = app.stateApi.getSelectedSize();

        if (!size) {
          app.ui.toast("Seleziona una dimensione", "warn");
          return;
        }

        app.session.addStructure(side, { type: "fol", size, x: position.x, y: position.y, source: "tap" });
        this.drawSide(side);
        markEditorDirty();
        app.ui.addLog(side, `1x fol ${size}mm`, "tap");
        app.ui.toast(`${size}mm -> Ovaio ${app.utils.sideLabel(side)}`);
        return;
      }

      if (app.state.selection.type === "ov") {
        app.session.addStructure(side, { type: "ov", x: position.x, y: position.y, source: "tap" });
        this.drawSide(side);
        markEditorDirty();
        app.ui.addLog(side, "Ovulazione", "tap");
        app.ui.toast(`Ovulazione -> Ovaio ${app.utils.sideLabel(side)}`);
        return;
      }

      if (app.state.selection.type === "cl") {
        const { clModal, clSurfInput, clCavityAreaInput } = app.dom.refs;
        app.stateApi.setPendingCL({ side, x: position.x, y: position.y, source: "tap" });
        clSurfInput.value = "";
        clCavityAreaInput.value = "";
        this.updateCLMeasurements();
        clModal.showModal();
        app.visitEditor.refreshOvarySwapButton();
        return;
      }

      if (app.state.selection.type === "cyst") {
        const { cystModal, cystSizeInput, cystSizeError } = app.dom.refs;
        if (app.sessionGroups && cystModal) {
          pendingCyst = { side, x: position.x, y: position.y, source: "tap" };
          cystSizeInput.value = "";
          cystSizeError.textContent = "";
          cystSizeInput.removeAttribute("aria-invalid");
          cystModal.showModal();
          return;
        }
        const size = app.stateApi.getSelectedSize() || 6;

        app.session.addStructure(side, {
          type: "cyst",
          size,
          x: position.x,
          y: position.y,
          source: "tap",
        });
        this.drawSide(side);
        markEditorDirty();
        app.ui.addLog(side, `Cisti ${size}mm`, "tap");
        app.ui.toast(`Cisti -> Ovaio ${app.utils.sideLabel(side)}`, "warn");
      }
    },

    closeCystModal() {
      pendingCyst = null;
      if (app.dom.refs.cystModal?.open) app.dom.refs.cystModal.close();
    },

    addPendingCyst(size) {
      if (!pendingCyst) return;
      const {side, ...position} = pendingCyst;
      app.session.addStructure(side, { ...position, type: "cyst", size });
      this.drawSide(side);
      markEditorDirty();
      const label = size === null ? "Cisti" : `Cisti ${clAreaFormatter.format(size)} mm`;
      app.ui.addLog(side, label, "tap");
      app.ui.toast(`${label} -> Ovaio ${app.utils.shortSideLabel(side)}`);
      this.closeCystModal();
    },

    handleDrop(side, event) {
      event.preventDefault();

      const canvas = app.dom.refs.canvases[side];
      const size = parseFloat(event.dataTransfer.getData("size")) || app.stateApi.getSelectedSize();

      if (!size) {
        return;
      }

      const position = app.utils.canvasPosition(canvas, event);

      if (!app.utils.isInsideOvary(canvas, position.x, position.y)) {
        app.ui.toast("Rilascia dentro l'ovaio", "warn");
        return;
      }

      app.session.addStructure(side, { type: "fol", size, x: position.x, y: position.y, source: "drag" });
      this.drawSide(side);
      markEditorDirty();
      app.ui.addLog(side, `1x fol ${size}mm (drag)`, "tap");
      app.ui.toast(`${size}mm -> ${app.utils.shortSideLabel(side)}`);
    },

    closeCLModal() {
      app.stateApi.clearPendingCL();
      app.dom.refs.clModal.close();
      app.visitEditor.refreshOvarySwapButton();
    },

    updateCLMeasurements() {
      const { clSurfInput, clCavityAreaInput, clNetAreaOutput, clAreaError } = app.dom.refs;
      const clSurf = parseCLArea(clSurfInput.value);
      const clCavityAreaMm2 = parseCLArea(clCavityAreaInput.value);
      const invalidTotal = clSurf !== null && !Number.isFinite(clSurf);
      const invalidCavity = clCavityAreaMm2 !== null && !Number.isFinite(clCavityAreaMm2);
      const cavityExceedsTotal = !invalidTotal && !invalidCavity &&
        clSurf !== null && clCavityAreaMm2 !== null && clCavityAreaMm2 > clSurf;
      const clNetAreaMm2 = app.domain.modelUtils.calculateNetLutealAreaMm2(clSurf, clCavityAreaMm2);
      const invalidInput = invalidTotal ? clSurfInput : (invalidCavity || cavityExceedsTotal ? clCavityAreaInput : null);

      clSurfInput.setAttribute("aria-invalid", String(invalidTotal));
      clCavityAreaInput.setAttribute("aria-invalid", String(invalidCavity || cavityExceedsTotal));
      clNetAreaOutput.value = clNetAreaMm2 === null ? "-" : clAreaFormatter.format(clNetAreaMm2);
      clAreaError.textContent = invalidTotal || invalidCavity
        ? "Inserisci una superficie valida, maggiore o uguale a zero."
        : cavityExceedsTotal ? "La cavit\u00e0 non pu\u00f2 superare la superficie complessiva." : "";

      return { clSurf, clCavityAreaMm2, clNetAreaMm2, invalidInput };
    },

    confirmCL() {
      if (!app.state.pendingCL) {
        return;
      }

      const { invalidInput, ...measurements } = this.updateCLMeasurements();

      if (invalidInput) {
        invalidInput.focus();
        return;
      }

      this.addPendingCL(measurements);
    },

    skipCL() {
      this.addPendingCL();
    },

    addPendingCL({ clSurf = null, clCavityAreaMm2 = null, clNetAreaMm2 = null } = {}) {
      const pending = app.state.pendingCL;

      if (!pending) {
        return;
      }

      app.session.addStructure(pending.side, {
        type: "cl",
        clSurf,
        clCavityAreaMm2,
        clNetAreaMm2,
        x: pending.x,
        y: pending.y,
        source: pending.source || "tap",
      });
      this.drawSide(pending.side);
      markEditorDirty();
      const areaLabel = clNetAreaMm2 !== null ? `${clAreaFormatter.format(clNetAreaMm2)} mm\u00b2 netti`
        : clSurf !== null ? `${clAreaFormatter.format(clSurf)} mm\u00b2` : "";
      app.ui.addLog(pending.side, areaLabel ? `CL ${areaLabel}` : "CL", "tap");
      app.ui.toast(`Corpo luteo${areaLabel ? ` ${areaLabel}` : ""} -> Ovaio ${app.utils.shortSideLabel(pending.side)}`, "gold");
      this.closeCLModal();
    },
  };
})();
