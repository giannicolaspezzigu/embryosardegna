(function () {
  const app = window.EmbryoApp;
  const MAX_GROUPS = 50;
  const NO_GROUP = "__none__";
  let newSessionEditor;
  let managementEditor;
  let newAnimalField;
  let managementAnimalField;
  let managementKey;

  function groupsOf(session) {
    return Array.isArray(session?.groups) ? session.groups : [];
  }

  function el(tag, className, label) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (label) element.textContent = label;
    return element;
  }

  function field(label, control) {
    const parent = el("label", "form-field");
    parent.append(el("span", "", label), control);
    return parent;
  }

  function mountEditor(oldCodeInput, prefix, allowIndividualRemove) {
    const oldField = oldCodeInput.closest("label");
    const limit = el("input");
    Object.assign(limit, { id: `${prefix}GroupCount`, type: "number", min: "0", max: String(MAX_GROUPS), step: "1", value: "0" });
    const countField = field("Numero di gruppi", limit);
    const list = el("div", "session-group-names");
    oldField.hidden = true;
    oldField.classList.add("session-groups-legacy");
    oldField.after(countField, list);
    let rows = [];
    let removedByCount = [];

    function render() {
      list.replaceChildren();
      list.hidden = !rows.length;
      rows.forEach((group, index) => {
        const row = el("div", "session-group-row");
        const name = el("input");
        Object.assign(name, { type: "text", id: `${prefix}GroupName${index + 1}`, maxLength: 80, value: group.name });
        name.addEventListener("input", () => { group.name = name.value; });
        row.append(field(`Nome gruppo ${index + 1}`, name));
        if (allowIndividualRemove) {
          const button = el("button", "secondary-btn session-group-remove", "\u00d7");
          button.type = "button";
          button.title = `Rimuovi gruppo ${index + 1}`;
          button.setAttribute("aria-label", button.title);
          button.addEventListener("click", () => {
            rows.splice(index, 1);
            removedByCount = [];
            render();
            (list.querySelectorAll("input")[Math.min(index, rows.length - 1)] || limit).focus();
          });
          row.append(button);
        }
        list.append(row);
      });
      limit.value = String(rows.length);
    }

    function syncCount() {
      const count = limit.valueAsNumber;
      if (!Number.isInteger(count) || count < 0 || count > MAX_GROUPS || count === rows.length) return;
      if (count < rows.length) removedByCount.unshift(...rows.splice(count));
      while (rows.length < count) {
        const used = new Set(rows.map((group) => group.name.trim().toLowerCase()));
        let nextNumber = rows.length + 1;
        while (used.has(`gruppo ${nextNumber}`)) nextNumber += 1;
        rows.push(removedByCount.shift() || { id: app.domain.modelUtils.createId("group"), name: `Gruppo ${nextNumber}` });
      }
      render();
    }

    limit.addEventListener("input", syncCount);
    limit.addEventListener("blur", () => { limit.value = String(rows.length); });
    return {
      reset(groups, disabled = false) {
        rows = groups.map(({id, name}) => ({id, name}));
        removedByCount = [];
        limit.disabled = disabled;
        render();
      },
      read({ creating = false } = {}) {
        syncCount();
        const seen = new Set();
        const inputs = list.querySelectorAll("input");
        const groups = [];
        for (const [index, group] of rows.entries()) {
          const name = group.name.trim() || `Gruppo ${index + 1}`;
          const key = name.toLowerCase();
          if (seen.has(key)) {
            app.ui.toast(`Nome gruppo ripetuto: ${name}`, "warn");
            inputs[index].focus();
            return null;
          }
          seen.add(key);
          groups.push({ id: creating ? app.domain.modelUtils.createId("group") : group.id, name });
        }
        return { groups, ...(creating ? { code: "" } : {}) };
      },
    };
  }

  function mountAnimalField(anchorInput, id) {
    const select = el("select");
    select.id = id;
    const label = field("Gruppo", select);
    label.classList.add("session-group-assignment");
    label.hidden = true;
    anchorInput.closest("label").after(label);
    return { select, label };
  }

  function fillOptions(select, groups, initialLabel) {
    select.replaceChildren(new Option(initialLabel, ""), ...groups.map(({name, id}) => new Option(name, id)));
  }

  function populateAnimal(control, session, animal, creating = false) {
    const groups = groupsOf(session);
    control.label.hidden = !groups.length || (!creating && !animal);
    fillOptions(control.select, groups, creating ? "Seleziona un gruppo" : "Senza gruppo");
    if (animal?.sessionId === session?.id && groups.some(({id}) => id === animal?.groupId)) {
      control.select.value = animal.groupId;
    }
  }

  function chooseDestinations(removed, remaining, members) {
    const dialog = el("dialog", "modal-box session-group-dialog");
    const title = el("h3", "", "Rimuovi gruppi");
    title.id = "sessionGroupDialogTitle";
    dialog.setAttribute("aria-labelledby", title.id);
    const form = el("form");
    form.method = "dialog";
    form.append(el("p", "", "Scegli dove spostare gli animali. Non verranno eliminati animali o visite."));
    const destinations = new Map();
    for (const group of removed) {
      const count = members.filter((animal) => animal.groupId === group.id).length;
      if (!count) {
        form.append(el("p", "", `${group.name}: nessun animale.`));
        continue;
      }
      const select = el("select");
      select.required = true;
      fillOptions(select, [...remaining, {id: NO_GROUP, name: "Senza gruppo"}], "Scegli destinazione");
      form.append(field(`${group.name}: ${count === 1 ? "1 animale" : `${count} animali`}`, select));
      destinations.set(group.id, select);
    }
    const buttons = el("div", "modal-btns");
    const cancel = el("button", "mb-skip", "Annulla");
    cancel.type = "button";
    cancel.addEventListener("click", () => dialog.close());
    const save = el("button", "mb-ok", "Conferma rimozione");
    save.type = "submit";
    save.value = "confirm";
    buttons.append(cancel, save);
    form.append(buttons);
    dialog.append(title, form);
    document.body.append(dialog);
    return new Promise((resolve) => {
      dialog.addEventListener("close", () => {
        const result = dialog.returnValue === "confirm"
          ? new Map([...destinations].map(([id, select]) => [id, select.value === NO_GROUP ? "" : select.value]))
          : null;
        dialog.remove();
        resolve(result);
      }, { once: true });
      dialog.showModal();
    });
  }

  function changedWhileEditing() {
    const error = new Error("I gruppi o le assegnazioni sono cambiati. Ricarica la sessione prima di riprovare.");
    error.code = "session-groups-changed";
    return error;
  }

  async function saveManagementSession(sessionId, patch) {
    const {repository, activeClinicId: clinicId} = app.data;
    const session = await repository.getSession(clinicId, sessionId);
    if (managementKey !== JSON.stringify([session.id, groupsOf(session)])) throw changedWhileEditing();
    const {groups, ...fields} = patch;
    if (repository.remote && JSON.stringify(groupsOf(session)) === JSON.stringify(groups)) {
      return repository.updateSession(sessionId, fields, {clinicId});
    }
    if (repository.remote && Object.keys(fields).some((key) => key !== "updatedBy" && fields[key] !== session[key])) {
      const error = new Error("Salva separatamente le modifiche alla sessione e quelle ai gruppi.");
      error.code = "session-groups-changed";
      throw error;
    }
    const keptIds = new Set(patch.groups.map((group) => group.id));
    const removed = groupsOf(session).filter((group) => !keptIds.has(group.id));
    const removedIds = new Set(removed.map((group) => group.id));
    const isAffected = (animal) => animal.sessionId === sessionId && removedIds.has(animal.groupId);
    const signature = (animals) => JSON.stringify(animals.map(({id, groupId}) => [id, groupId]).sort());
    let affected = [];
    let destinations = new Map();
    if (removed.length) {
      affected = (await repository.listAnimals(clinicId)).filter(isAffected);
      destinations = await chooseDestinations(removed, patch.groups, affected);
      if (!destinations) return null;
    }

    if (repository.remote) {
      return repository.changeSessionGroups(clinicId, sessionId, {
        expectedGroups: groupsOf(session),
        groups,
        assignments: affected.map(({id, animalCode, groupId}) => ({
          id, animalCode, expectedGroupId: groupId, groupId: destinations.get(groupId),
        })),
      });
    }

    // Stage both edits in the isolated store, then persist them together or keep the original snapshot.
    const original = repository.local.store;
    const draft = Object.create(repository.local);
    draft.store = app.domain.helpers.deepClone(original);
    const current = await draft.getSession(clinicId, sessionId);
    if (JSON.stringify(groupsOf(current)) !== JSON.stringify(groupsOf(session))) throw changedWhileEditing();
    if (removed.length && signature((await draft.listAnimals(clinicId)).filter(isAffected)) !== signature(affected)) {
      throw changedWhileEditing();
    }
    const updated = await draft.updateSession(sessionId, patch, { clinicId });
    for (const {id, groupId} of affected) {
      await draft.updateAnimal(id, {groupId: destinations.get(groupId), groupName: ""}, {clinicId});
    }
    repository.local.store = draft.store;
    try {
      await repository.persistState({ required: true });
    } catch (error) {
      repository.local.store = original;
      throw error;
    }
    return updated;
  }

  app.sessionGroups = {
    mount() {
      if (newSessionEditor) return;
      const refs = app.dom.refs;
      newSessionEditor = mountEditor(refs.newSessionCodeInput, "newSession", false);
      managementEditor = mountEditor(refs.managementSessionCodeInput, "managementSession", true);
      newAnimalField = mountAnimalField(refs.animalFarmInput, "animalGroupInput");
      managementAnimalField = mountAnimalField(refs.managementAnimalSessionInput, "managementAnimalGroupInput");
      refs.managementAnimalSessionInput.addEventListener("change", () => {
        const session = app.state.workspace.sessions.find(({id}) => id === refs.managementAnimalSessionInput.value);
        populateAnimal(managementAnimalField, session, app.state.workspace.selectedAnimal);
      });
    },
    readNewSessionFields: () => newSessionEditor.read(),
    resetNewSessionFields: () => newSessionEditor.reset([]),
    populateManagementSession(session, isUnassigned) {
      const key = JSON.stringify([session?.id, groupsOf(session)]);
      if (managementKey !== key) {
        managementKey = key;
        managementEditor.reset(groupsOf(session), !session || isUnassigned);
      }
    },
    readManagementSessionFields: (options) => managementEditor.read(options),
    populateNewAnimal: (session) => populateAnimal(newAnimalField, session, null, true),
    populateManagementAnimal: (session, animal) => populateAnimal(managementAnimalField, session, animal),
    readNewAnimalFields(session) {
      const groups = groupsOf(session);
      if (!groups.length) return {};
      const groupId = newAnimalField.select.value;
      if (groups.some(({id}) => id === groupId)) return {groupId};
      app.ui.toast("Seleziona il gruppo dell'animale", "warn");
      newAnimalField.select.focus();
      return null;
    },
    readManagementAnimalFields(session, animal) {
      const groups = groupsOf(session);
      const groupId = managementAnimalField.select.value;
      if (groupId && !groups.some(({id}) => id === groupId)) {
        app.ui.toast("Seleziona un gruppo della sessione", "warn");
        managementAnimalField.select.focus();
        return null;
      }
      if (session?.id === animal.sessionId && (!groups.length || (!groupId && !animal.groupId))) return {};
      return {groupId, groupName: ""};
    },
    saveManagementSession,
  };
})();
