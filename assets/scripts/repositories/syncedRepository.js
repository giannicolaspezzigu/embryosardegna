(function () {
  const app = (window.EmbryoApp = window.EmbryoApp || {});
  const repositories = (app.repositories = app.repositories || {});

  const DEVICE_ID_STORAGE_KEY = "embryosardegna.sync.deviceId";
  const STATE_VERSION = 1;
  const STATUS_SYNCED = "synced";
  const STATUS_PENDING = "pending";
  const STATUS_ERROR = "error";
  const DEFAULT_POLL_INTERVAL_MS = 300000;
  const DEFAULT_SCHEDULE_DELAY_MS = 600;
  const FOREGROUND_SCHEDULE_DELAY_MS = 150;
  const MANUAL_REVISION_CHECK_TIMEOUT_MS = 10000;

  function deepClone(value) {
    return app.domain.helpers.deepClone(value);
  }

  function nowIso() {
    return app.domain.modelUtils.nowIso();
  }

  function toTimestamp(value) {
    const timestamp = value ? new Date(value).getTime() : NaN;
    return Number.isFinite(timestamp) ? timestamp : 0;
  }

  function stringifyError(error) {
    if (!error) {
      return "Errore sconosciuto";
    }

    if (typeof error === "string") {
      return error;
    }

    return error.message || String(error);
  }

  function getOrCreateDeviceId() {
    let deviceId = app.platform.storage.getItem(DEVICE_ID_STORAGE_KEY);

    if (!deviceId) {
      deviceId = app.domain.modelUtils.createId("device");
      app.platform.storage.setItem(DEVICE_ID_STORAGE_KEY, deviceId);
    }

    return deviceId;
  }

  function createQueueEntry(action, entityType, entityId) {
    return {
      id: app.domain.modelUtils.createId("syncop"),
      action,
      entityType,
      entityId,
      createdAt: nowIso(),
    };
  }

  function buildEntityKey(entityType, entityId) {
    return `${entityType}:${entityId}`;
  }

  function isAnimalRegistration(entry) {
    return entry.action === "upsert" && entry.entityType === "animal" && entry.registration === true;
  }

  function omitRegistrationDrafts(snapshot, draftIds) {
    if (!draftIds.size) {
      return snapshot;
    }
    return {
      ...snapshot,
      animals: snapshot.animals.filter((animal) => !draftIds.has(animal.id)),
      visits: snapshot.visits.filter((visit) => !draftIds.has(visit.animalId)),
      pregnancyChecks: snapshot.pregnancyChecks.filter((check) => !draftIds.has(check.animalId)),
    };
  }

  function isRegistrationTombstone(tombstone, draftIds) {
    return Boolean(tombstone && (draftIds.has(tombstone.animalId) ||
      (tombstone.entityType === "animal" && draftIds.has(tombstone.entityId))));
  }

  function omitRegistrationTombstones(tombstones, draftIds) {
    return draftIds.size ? Object.fromEntries(Object.entries(tombstones).filter(([, tombstone]) =>
      !isRegistrationTombstone(tombstone, draftIds))) : tombstones;
  }

  function createTombstone(entityType, entityId, options) {
    const settings = options || {};
    const deletedAt = settings.deletedAt || nowIso();

    return {
      key: buildEntityKey(entityType, entityId),
      entityType,
      entityId,
      clinicId: settings.clinicId || "clinic_main",
      animalId: settings.animalId || null,
      visitId: settings.visitId || null,
      ...(settings.sessionId ? { sessionId: settings.sessionId } : {}),
      deletedAt,
      updatedAt: deletedAt,
      updatedBy: settings.updatedBy || "system",
      deviceId: settings.deviceId || "",
    };
  }

  function getRecordUpdatedAt(record) {
    if (!record) {
      return 0;
    }

    return toTimestamp(record.updatedAt || record.createdAt || record.visitAt || record.checkAt || record.capturedAt || record.eventAt);
  }

  function getTombstoneUpdatedAt(tombstone) {
    return toTimestamp(tombstone && (tombstone.deletedAt || tombstone.updatedAt));
  }

  function normalizeSyncedRecord(record) {
    const nextRecord = deepClone(record || {});

    if (Object.prototype.hasOwnProperty.call(nextRecord, "syncStatus")) {
      nextRecord.syncStatus = STATUS_SYNCED;
    }

    return nextRecord;
  }

  function chooseWinner(localRecord, remoteRecord, localTombstone, remoteTombstone) {
    const candidates = [];

    if (localRecord) {
      candidates.push({
        kind: "record",
        source: "local",
        timestamp: getRecordUpdatedAt(localRecord),
        payload: localRecord,
      });
    }

    if (remoteRecord) {
      candidates.push({
        kind: "record",
        source: "remote",
        timestamp: getRecordUpdatedAt(remoteRecord),
        payload: remoteRecord,
      });
    }

    if (localTombstone) {
      candidates.push({
        kind: "tombstone",
        source: "local",
        timestamp: getTombstoneUpdatedAt(localTombstone),
        payload: localTombstone,
      });
    }

    if (remoteTombstone) {
      candidates.push({
        kind: "tombstone",
        source: "remote",
        timestamp: getTombstoneUpdatedAt(remoteTombstone),
        payload: remoteTombstone,
      });
    }

    if (!candidates.length) {
      return null;
    }

    candidates.sort((left, right) => {
      if (right.timestamp !== left.timestamp) {
        return right.timestamp - left.timestamp;
      }

      if (left.kind !== right.kind) {
        return left.kind === "tombstone" ? -1 : 1;
      }

      // Retry the complete visit if its first write reached the server without all its relations.
      if (left.kind === "record" && localRecord && remoteRecord && localRecord.visitAt &&
          localRecord.animalId === remoteRecord.animalId && localRecord.deviceId &&
          localRecord.deviceId === remoteRecord.deviceId && localRecord.syncStatus === STATUS_PENDING) {
        return left.source === "local" ? -1 : 1;
      }

      if (left.source !== right.source) {
        return left.source === "remote" ? -1 : 1;
      }

      return 0;
    });

    return candidates[0];
  }

  function createClinicNode(clinicRecord) {
    return {
      record: clinicRecord,
      members: {},
      sessions: {},
      animals: {},
    };
  }

  function createAnimalNode(animalRecord) {
    return {
      record: animalRecord,
      visits: {},
      pregnancyChecks: {},
    };
  }

  function createVisitNode(visitRecord) {
    return {
      record: visitRecord,
      attachments: {},
      events: {},
    };
  }

  function createUnassignedSessionRecord(clinicId) {
    return app.domain.normalizers.session(
      app.domain.helpers.mergeDeep(app.domain.models.createUnassignedSessionTemplate(), {
        clinicId,
      })
    );
  }

  function createEmptyStore() {
    return {
      clinics: {},
    };
  }

  function hasHydratedClinicStore(store, clinicId) {
    const clinicNode = store && store.clinics && store.clinics[clinicId];
    return Boolean(clinicNode && clinicNode.record);
  }

  function isFinitePositiveNumber(value) {
    return Number.isFinite(value) && value > 0;
  }

  function resolvePollIntervalMs(value) {
    if (!Number.isFinite(value)) {
      return DEFAULT_POLL_INTERVAL_MS;
    }

    return Math.max(0, Number(value));
  }

  function resolveScheduleOptions(reasonOrOptions, delayOrOptions, explicitOptions) {
    const output = {
      reason: "scheduled",
      delayMs: DEFAULT_SCHEDULE_DELAY_MS,
      silent: false,
      force: false,
    };

    if (typeof reasonOrOptions === "string") {
      output.reason = reasonOrOptions || output.reason;
    } else if (reasonOrOptions && typeof reasonOrOptions === "object") {
      return resolveScheduleOptions(reasonOrOptions.reason, reasonOrOptions.delayMs, reasonOrOptions);
    }

    if (isFinitePositiveNumber(delayOrOptions)) {
      output.delayMs = delayOrOptions;
    } else if (delayOrOptions && typeof delayOrOptions === "object") {
      explicitOptions = delayOrOptions;
    }

    if (explicitOptions && typeof explicitOptions === "object") {
      if (typeof explicitOptions.reason === "string" && explicitOptions.reason) {
        output.reason = explicitOptions.reason;
      }

      if (isFinitePositiveNumber(explicitOptions.delayMs)) {
        output.delayMs = explicitOptions.delayMs;
      }

      output.silent = explicitOptions.silent === true;
      output.force = explicitOptions.force === true;
    }

    return output;
  }

  function resolveRunSyncOptions(options) {
    const settings = options || {};
    const reason = settings.reason || "manual";

    return {
      reason,
      silent: settings.silent === true,
      reportBootProgress: settings.reportBootProgress === true || reason === "bootstrap",
    };
  }

  function isPassiveSyncReason(reason) {
    return (
      reason === "bootstrap" ||
      reason === "network-online" ||
      reason === "poll" ||
      reason === "remote-revision" ||
      reason === "visibility-visible" ||
      reason === "window-focus"
    );
  }

  function reportBootSyncProgress(runOptions, progress, message) {
    if (!runOptions || !runOptions.reportBootProgress) {
      return;
    }

    if (!app.ui || typeof app.ui.updateBootLoading !== "function") {
      return;
    }

    app.ui.updateBootLoading(progress, message, "Sincronizzazione iniziale");
  }

  function createEmptySnapshot(defaultClinicId) {
    return {
      clinic: app.domain.normalizers.clinic({
        id: defaultClinicId,
        name: "Embryo Sardegna",
      }),
      sessions: [],
      animals: [],
      visits: [],
      pregnancyChecks: [],
    };
  }

  function createBaseSyncMeta(defaultClinicId) {
    return {
      version: STATE_VERSION,
      clinicId: defaultClinicId,
      deviceId: getOrCreateDeviceId(),
      queue: [],
      tombstones: {},
      animalAliases: {},
      registrationConflicts: {},
      lastSyncAt: null,
      lastError: null,
      lastRemoteRevision: null,
      networkOnline: app.platform.network.isOnline(),
      syncing: false,
      pendingDerivedRefresh: {
        animalIds: [],
        sessionIds: [],
      },
    };
  }

  function normalizeDerivedRefreshTargets(value) {
    const input = value || {};

    return {
      animalIds: Array.from(new Set((input.animalIds || []).filter(Boolean).map((animalId) => String(animalId)))),
      sessionIds: Array.from(new Set((input.sessionIds || []).filter(Boolean).map((sessionId) => String(sessionId)))),
    };
  }

  function normalizeSyncMeta(value, defaultClinicId) {
    const base = createBaseSyncMeta(defaultClinicId);
    const input = value || {};

    return {
      version: input.version || base.version,
      clinicId: input.clinicId || base.clinicId,
      deviceId: input.deviceId || base.deviceId,
      queue: Array.isArray(input.queue) ? input.queue.map((entry) => deepClone(entry)) : [],
      tombstones: input.tombstones ? deepClone(input.tombstones) : {},
      animalAliases: input.animalAliases ? deepClone(input.animalAliases) : {},
      registrationConflicts: input.registrationConflicts ? deepClone(input.registrationConflicts) : {},
      lastSyncAt: input.lastSyncAt || null,
      lastError: input.lastError || null,
      lastRemoteRevision: input.lastRemoteRevision || null,
      networkOnline: typeof input.networkOnline === "boolean" ? input.networkOnline : base.networkOnline,
      syncing: false,
      pendingDerivedRefresh: normalizeDerivedRefreshTargets(input.pendingDerivedRefresh || base.pendingDerivedRefresh),
    };
  }

  function cloneVisitFromNode(visitNode) {
    const visitRecord = deepClone(visitNode.record);

    visitRecord.attachments = Object.keys(visitNode.attachments || {}).map((attachmentId) => {
      return deepClone(visitNode.attachments[attachmentId]);
    });
    visitRecord.events = Object.keys(visitNode.events || {}).map((eventId) => {
      return deepClone(visitNode.events[eventId]);
    });

    return visitRecord;
  }

  function buildSnapshotFromLocalStore(store, clinicId) {
    const snapshot = createEmptySnapshot(clinicId);
    const clinicNode = store && store.clinics ? store.clinics[clinicId] : null;

    if (!clinicNode) {
      snapshot.sessions = [createUnassignedSessionRecord(clinicId)];
      return snapshot;
    }

    snapshot.clinic = deepClone(clinicNode.record);
    snapshot.sessions = Object.keys(clinicNode.sessions || {}).map((sessionId) => deepClone(clinicNode.sessions[sessionId]));

    Object.keys(clinicNode.animals || {}).forEach((animalId) => {
      const animalNode = clinicNode.animals[animalId];
      const animalRecord = deepClone(animalNode.record);

      snapshot.animals.push(animalRecord);

      Object.keys(animalNode.visits || {}).forEach((visitId) => {
        snapshot.visits.push(cloneVisitFromNode(animalNode.visits[visitId]));
      });

      Object.keys(animalNode.pregnancyChecks || {}).forEach((checkId) => {
        const check = deepClone(animalNode.pregnancyChecks[checkId]);
        check.clinicId = check.clinicId || clinicId;
        check.animalId = check.animalId || animalId;
        snapshot.pregnancyChecks.push(check);
      });
    });

    if (!snapshot.sessions.some((session) => session.id === app.domain.modelUtils.UNASSIGNED_SESSION_ID)) {
      snapshot.sessions.unshift(createUnassignedSessionRecord(clinicId));
    }

    return snapshot;
  }

  async function buildSnapshotFromRepository(repository, clinicId, options) {
    const settings = options || {};
    const onProgress = typeof settings.onProgress === "function" ? settings.onProgress : function () {};
    const isInterrupted = settings.isInterrupted || (() => false);
    const snapshot = createEmptySnapshot(clinicId);

    if (!repository) {
      snapshot.sessions = [createUnassignedSessionRecord(clinicId)];
      return snapshot;
    }

    onProgress(50, "Lettura profilo clinica...");
    snapshot.clinic = await repository.getClinic(clinicId);
    if (isInterrupted()) {
      return null;
    }

    onProgress(54, "Caricamento sessioni disponibili...");
    snapshot.sessions = await repository.listSessions(clinicId);
    if (isInterrupted()) {
      return null;
    }

    onProgress(58, "Caricamento elenco animali...");
    snapshot.animals = await repository.listAnimals(clinicId);

    for (let index = 0; index < snapshot.animals.length; index += 1) {
      if (isInterrupted()) {
        return null;
      }
      const animal = snapshot.animals[index];
      const progress = snapshot.animals.length ? 60 + Math.round(((index + 1) / snapshot.animals.length) * 12) : 72;

      onProgress(progress, `Caricamento visite e allegati ${index + 1}/${snapshot.animals.length}...`);

      const [visits, pregnancyChecks] = await Promise.all([
        repository.listAnimalVisits(clinicId, animal.id),
        repository.listPregnancyChecks(clinicId, animal.id),
      ]);

      visits.forEach((visit) => {
        snapshot.visits.push(deepClone(visit));
      });

      pregnancyChecks.forEach((check) => {
        const nextCheck = deepClone(check);
        nextCheck.clinicId = nextCheck.clinicId || clinicId;
        nextCheck.animalId = nextCheck.animalId || animal.id;
        snapshot.pregnancyChecks.push(nextCheck);
      });
    }

    if (!snapshot.sessions.some((session) => session.id === app.domain.modelUtils.UNASSIGNED_SESSION_ID)) {
      snapshot.sessions.unshift(createUnassignedSessionRecord(clinicId));
    }

    return isInterrupted() ? null : snapshot;
  }

  function buildStoreFromSnapshot(snapshot, clinicId) {
    const store = createEmptyStore();
    const clinicRecord = app.domain.normalizers.clinic(snapshot.clinic || { id: clinicId, name: "Embryo Sardegna" });
    const clinicNode = createClinicNode(clinicRecord);

    (snapshot.sessions || []).forEach((sessionRecord) => {
      const normalizedSession = app.domain.normalizers.session(sessionRecord);
      clinicNode.sessions[normalizedSession.id] = normalizedSession;
    });

    if (!clinicNode.sessions[app.domain.modelUtils.UNASSIGNED_SESSION_ID]) {
      const unassigned = createUnassignedSessionRecord(clinicId);
      clinicNode.sessions[unassigned.id] = unassigned;
    }

    (snapshot.animals || []).forEach((animalRecord) => {
      const normalizedAnimal = app.domain.normalizers.animal(animalRecord);
      clinicNode.animals[normalizedAnimal.id] = createAnimalNode(normalizedAnimal);
    });

    (snapshot.visits || []).forEach((visitRecord) => {
      const animalNode = clinicNode.animals[visitRecord.animalId];

      if (!animalNode) {
        return;
      }

      const visitPayload = deepClone(visitRecord);
      const attachments = Array.isArray(visitPayload.attachments) ? visitPayload.attachments.slice() : [];
      const events = Array.isArray(visitPayload.events) ? visitPayload.events.slice() : [];

      delete visitPayload.attachments;
      delete visitPayload.events;

      const normalizedVisit = app.domain.normalizers.visit(visitPayload);
      const visitNode = createVisitNode(normalizedVisit);

      attachments.forEach((attachmentRecord) => {
        const normalizedAttachment = app.domain.normalizers.attachment(attachmentRecord);
        visitNode.attachments[normalizedAttachment.id] = normalizedAttachment;
      });

      events.forEach((eventRecord) => {
        const normalizedEvent = app.domain.normalizers.protocolEvent(eventRecord);
        visitNode.events[normalizedEvent.id] = normalizedEvent;
      });

      animalNode.visits[normalizedVisit.id] = visitNode;
    });

    (snapshot.pregnancyChecks || []).forEach((checkRecord) => {
      const animalNode = clinicNode.animals[checkRecord.animalId];

      if (!animalNode) {
        return;
      }

      const normalizedCheck = app.domain.normalizers.pregnancyCheck(checkRecord);
      animalNode.pregnancyChecks[normalizedCheck.id] = normalizedCheck;
    });

    store.clinics[clinicId] = clinicNode;
    return store;
  }

  function mapRecordsById(records) {
    const map = {};

    (records || []).forEach((record) => {
      if (!record || !record.id) {
        return;
      }

      map[record.id] = deepClone(record);
    });

    return map;
  }

  function filterTombstonesByType(tombstones, entityType) {
    const output = {};

    Object.keys(tombstones || {}).forEach((key) => {
      const tombstone = tombstones[key];

      if (tombstone && tombstone.entityType === entityType) {
        output[tombstone.entityId] = deepClone(tombstone);
      }
    });

    return output;
  }

  function mergeRecordsByType(entityType, localRecords, remoteRecords, localTombstones, remoteTombstones) {
    const localMap = mapRecordsById(localRecords);
    const remoteMap = mapRecordsById(remoteRecords);
    const localTombMap = filterTombstonesByType(localTombstones, entityType);
    const remoteTombMap = filterTombstonesByType(remoteTombstones, entityType);
    const ids = Array.from(
      new Set(
        Object.keys(localMap)
          .concat(Object.keys(remoteMap))
          .concat(Object.keys(localTombMap))
          .concat(Object.keys(remoteTombMap))
      )
    );
    const records = [];
    const tombstones = {};

    ids.forEach((entityId) => {
      const winner = chooseWinner(localMap[entityId], remoteMap[entityId], localTombMap[entityId], remoteTombMap[entityId]);

      if (!winner) {
        return;
      }

      if (winner.kind === "tombstone") {
        tombstones[winner.payload.key] = deepClone(winner.payload);
        return;
      }

      records.push(normalizeSyncedRecord(winner.payload));
    });

    return {
      records,
      tombstones,
    };
  }

  function filterScopedAnimalDeletions(tombstones, ...snapshots) {
    if (!Object.values(tombstones || {}).some((tombstone) => tombstone && tombstone.entityType === "animal" && tombstone.sessionId)) {
      return tombstones;
    }

    const applicable = { ...tombstones };
    function checkScope(animalId, record) {
      const key = buildEntityKey("animal", animalId);
      const tombstone = applicable[key];
      if (tombstone && tombstone.sessionId && getRecordSessionId(record) !== tombstone.sessionId) {
        delete applicable[key];
      }
    }

    snapshots.forEach((snapshot) => {
      (snapshot.animals || []).forEach((animal) => checkScope(animal.id, animal));
      (snapshot.visits || []).forEach((visit) => checkScope(visit.animalId, visit));
    });
    return applicable;
  }

  function mergeSnapshots(localSnapshot, remoteSnapshot, localTombstones, remoteTombstones, clinicId) {
    const mergedSessions = mergeRecordsByType("session", localSnapshot.sessions, remoteSnapshot.sessions, localTombstones, remoteTombstones);
    const mergedAnimals = mergeRecordsByType("animal", localSnapshot.animals, remoteSnapshot.animals,
      filterScopedAnimalDeletions(localTombstones, localSnapshot, remoteSnapshot),
      filterScopedAnimalDeletions(remoteTombstones, localSnapshot, remoteSnapshot));
    const mergedVisits = mergeRecordsByType("visit", localSnapshot.visits, remoteSnapshot.visits, localTombstones, remoteTombstones);
    const mergedPregnancyChecks = mergeRecordsByType(
      "pregnancyCheck",
      localSnapshot.pregnancyChecks,
      remoteSnapshot.pregnancyChecks,
      localTombstones,
      remoteTombstones
    );
    const clinic = deepClone(remoteSnapshot.clinic || localSnapshot.clinic || { id: clinicId, name: "Embryo Sardegna" });
    const tombstones = Object.assign({}, mergedSessions.tombstones, mergedAnimals.tombstones, mergedVisits.tombstones, mergedPregnancyChecks.tombstones);
    const sessions = mergedSessions.records.slice();

    if (!sessions.some((session) => session.id === app.domain.modelUtils.UNASSIGNED_SESSION_ID)) {
      sessions.unshift(normalizeSyncedRecord(createUnassignedSessionRecord(clinicId)));
    }

    const sessionMap = mapRecordsById(sessions);
    const animals = mergedAnimals.records.map((animal) => {
      const nextAnimal = deepClone(animal);

      if (!sessionMap[nextAnimal.sessionId]) {
        nextAnimal.sessionId = app.domain.modelUtils.UNASSIGNED_SESSION_ID;
        nextAnimal.sessionName = app.domain.modelUtils.UNASSIGNED_SESSION_NAME;
      } else {
        nextAnimal.sessionName = sessionMap[nextAnimal.sessionId].name;
      }

      return normalizeSyncedRecord(nextAnimal);
    });
    const animalMap = mapRecordsById(animals);
    const visits = mergedVisits.records
      .filter((visit) => animalMap[visit.animalId])
      .map((visit) => {
        const nextVisit = deepClone(visit);
        const parentAnimal = animalMap[nextVisit.animalId];

        if (!sessionMap[nextVisit.sessionId]) {
          nextVisit.sessionId = parentAnimal.sessionId;
          nextVisit.sessionName = parentAnimal.sessionName;
        } else {
          nextVisit.sessionName = sessionMap[nextVisit.sessionId].name;
        }

        nextVisit.attachments = Array.isArray(nextVisit.attachments)
          ? nextVisit.attachments.map((attachment) => normalizeSyncedRecord(attachment))
          : [];
        nextVisit.events = Array.isArray(nextVisit.events)
          ? nextVisit.events.map((eventRecord) => normalizeSyncedRecord(eventRecord))
          : [];

        return normalizeSyncedRecord(nextVisit);
      });
    const pregnancyChecks = mergedPregnancyChecks.records
      .filter((check) => animalMap[check.animalId])
      .map((check) => normalizeSyncedRecord(check));

    return {
      snapshot: {
        clinic,
        sessions,
        animals,
        visits,
        pregnancyChecks,
      },
      tombstones,
    };
  }

  function snapshotRecordMap(snapshot, key) {
    return mapRecordsById(snapshot[key] || []);
  }

  function hasDifferentRecord(left, right) {
    return JSON.stringify(left || null) !== JSON.stringify(right || null);
  }

  function normalizeRecordForComparison(record) {
    const normalized = normalizeSyncedRecord(record);
    ["attachments", "events"].forEach((key) => {
      if (Array.isArray(normalized[key])) {
        normalized[key] = normalized[key].map(normalizeSyncedRecord).sort((a, b) => a.id.localeCompare(b.id));
      }
    });
    return normalized;
  }

  function recordsMatchAfterSync(left, right) {
    return !hasDifferentRecord(normalizeRecordForComparison(left), normalizeRecordForComparison(right));
  }

  function getRecordSessionId(record) {
    return (record && record.sessionId) || app.domain.modelUtils.UNASSIGNED_SESSION_ID;
  }

  function createDerivedRefreshTargets() {
    return {
      animalIds: [],
      sessionIds: [],
    };
  }

  function addUniqueTarget(targets, key, value) {
    if (!targets || !value || !Array.isArray(targets[key]) || targets[key].indexOf(value) >= 0) {
      return;
    }

    targets[key].push(value);
  }

  function addDerivedRefreshForVisit(targets, visitRecord, previousVisitRecord) {
    if (!targets || !visitRecord) {
      return;
    }

    addUniqueTarget(targets, "animalIds", visitRecord.animalId);
    addUniqueTarget(targets, "sessionIds", getRecordSessionId(visitRecord));

    if (previousVisitRecord) {
      addUniqueTarget(targets, "sessionIds", getRecordSessionId(previousVisitRecord));
    }
  }

  function mergeDerivedRefreshTargets(targets, nextTargets) {
    const normalizedTargets = normalizeDerivedRefreshTargets(nextTargets);

    normalizedTargets.animalIds.forEach((animalId) => {
      addUniqueTarget(targets, "animalIds", animalId);
    });
    normalizedTargets.sessionIds.forEach((sessionId) => {
      addUniqueTarget(targets, "sessionIds", sessionId);
    });
  }

  function hasDerivedRefreshTargets(targets) {
    const normalizedTargets = normalizeDerivedRefreshTargets(targets);
    return normalizedTargets.animalIds.length > 0 || normalizedTargets.sessionIds.length > 0;
  }

  function countDerivedRefreshTargets(targets) {
    const normalizedTargets = normalizeDerivedRefreshTargets(targets);
    return normalizedTargets.animalIds.length + normalizedTargets.sessionIds.length;
  }

  function getClinicNodeFromStore(store, clinicId) {
    return store && store.clinics ? store.clinics[clinicId] : null;
  }

  function findLocalVisitRecord(store, clinicId, visitId) {
    const clinicNode = getClinicNodeFromStore(store, clinicId);

    if (!clinicNode) {
      return null;
    }

    const animalIds = Object.keys(clinicNode.animals || {});

    for (let index = 0; index < animalIds.length; index += 1) {
      const animalNode = clinicNode.animals[animalIds[index]];
      const visitNode = animalNode && animalNode.visits ? animalNode.visits[visitId] : null;

      if (visitNode) {
        return cloneVisitFromNode(visitNode);
      }
    }

    return null;
  }

  function findLocalPregnancyCheckRecord(store, clinicId, checkId) {
    const clinicNode = getClinicNodeFromStore(store, clinicId);

    if (!clinicNode) {
      return null;
    }

    const animalIds = Object.keys(clinicNode.animals || {});

    for (let index = 0; index < animalIds.length; index += 1) {
      const pregnancyChecks = clinicNode.animals[animalIds[index]].pregnancyChecks || {};

      if (pregnancyChecks[checkId]) {
        const check = deepClone(pregnancyChecks[checkId]);
        check.clinicId = check.clinicId || clinicId;
        check.animalId = check.animalId || animalIds[index];
        return check;
      }
    }

    return null;
  }

  function markLocalRecordSynced(store, clinicId, entityType, entityId) {
    const clinicNode = getClinicNodeFromStore(store, clinicId);

    if (!clinicNode) {
      return false;
    }

    if (entityType === "session" && clinicNode.sessions && clinicNode.sessions[entityId]) {
      clinicNode.sessions[entityId] = normalizeSyncedRecord(clinicNode.sessions[entityId]);
      return true;
    }

    if (entityType === "animal" && clinicNode.animals && clinicNode.animals[entityId]) {
      clinicNode.animals[entityId].record = normalizeSyncedRecord(clinicNode.animals[entityId].record);
      return true;
    }

    if (entityType === "visit") {
      const animalIds = Object.keys(clinicNode.animals || {});

      for (let index = 0; index < animalIds.length; index += 1) {
        const visits = clinicNode.animals[animalIds[index]].visits || {};

        if (visits[entityId]) {
          visits[entityId].record = normalizeSyncedRecord(visits[entityId].record);
          return true;
        }
      }
    }

    if (entityType === "pregnancyCheck") {
      const animalIds = Object.keys(clinicNode.animals || {});

      for (let index = 0; index < animalIds.length; index += 1) {
        const pregnancyChecks = clinicNode.animals[animalIds[index]].pregnancyChecks || {};

        if (pregnancyChecks[entityId]) {
          pregnancyChecks[entityId] = normalizeSyncedRecord(pregnancyChecks[entityId]);
          return true;
        }
      }
    }

    return false;
  }

  function getVisitPayloadWithoutRelations(visit) {
    const payload = deepClone(visit);

    delete payload.attachments;
    delete payload.events;

    return payload;
  }

  function createEmptyLocalRepository(defaultClinicId, seedDemo) {
    const localRepository = new repositories.MockEmbryoRepository({
      defaultClinicId,
    });

    if (seedDemo === false) {
      localRepository.store = createEmptyStore();
    }

    return localRepository;
  }

  function SyncedEmbryoRepository(options) {
    const settings = options || {};

    this.name = settings.remoteRepository ? "synced" : "local";
    this.defaultClinicId = settings.defaultClinicId || "clinic_main";
    this.remote = settings.remoteRepository || null;
    this.stateStore =
      settings.stateStore ||
      new repositories.LocalStateStore({
        dbName: settings.stateDbName || `embryosardegna_state_${this.defaultClinicId}`,
      });
    this.local = createEmptyLocalRepository(this.defaultClinicId, settings.seedLocalDemo !== false && !this.remote);
    this.listeners = [];
    this.dataListeners = [];
    this.syncTimer = null;
    this.syncTimerDueAt = 0;
    this.syncTimerForced = false;
    this.localFlushTimer = null;
    this.localFlushTimerDueAt = 0;
    this.localFlushPromise = null;
    this.flushingAnimalRegistrations = false;
    this.registeringAnimals = new Set();
    this.registrationNeedsPersistence = false;
    this.pullTimer = null;
    this.syncPromise = null;
    this.manualRevisionCheck = null;
    this.manualRevisionCheckError = null;
    this.interruptRemoteSnapshotRead = null;
    this.publishingClinicRevisions = new Set();
    this.lastPublishedClinicRevision = null;
    this.autoSyncBound = false;
    this.remoteMarkerUnsubscribe = null;
    this.remoteMarkerListening = false;
    this.lastObservedRemoteRevision = null;
    this.pollIntervalMs = resolvePollIntervalMs(settings.pollIntervalMs);
    this.syncOnWindowFocus = settings.syncOnWindowFocus !== false;
    this.syncOnVisibility = settings.syncOnVisibility !== false;
    this.syncMeta = createBaseSyncMeta(this.defaultClinicId);
    this.readyPromise = this.bootstrap(settings);
    this.networkUnsubscribe = app.platform.network.onStatusChange((online) => {
      this.syncMeta.networkOnline = Boolean(online);
      this.emitSyncState();
      this.persistState();

      if (online) {
        this.scheduleSync("network-online", {
          delayMs: FOREGROUND_SCHEDULE_DELAY_MS,
          silent: true,
        });
      }
    });
  }

  SyncedEmbryoRepository.prototype.bootstrap = async function (settings) {
    const persistedState = await this.stateStore.load();
    let hasLocalCache = false;
    let scheduleBootstrapSync = false;

    if (persistedState && persistedState.store) {
      this.local.store = deepClone(persistedState.store);
      this.syncMeta = normalizeSyncMeta(persistedState.sync, this.defaultClinicId);
      this.lastObservedRemoteRevision = this.syncMeta.lastRemoteRevision || null;
      hasLocalCache = hasHydratedClinicStore(this.local.store, this.defaultClinicId);
    } else {
      this.syncMeta = createBaseSyncMeta(this.defaultClinicId);
      this.lastObservedRemoteRevision = null;

      if (this.remote) {
        this.local.store = createEmptyStore();
      }

      await this.persistState();
    }

    this.syncMeta.networkOnline = app.platform.network.isOnline();
    this.emitSyncState();

    if (this.remote && this.syncMeta.networkOnline) {
      const syncOptions = {
        reason: "bootstrap",
        silent: true,
      };

      if (hasLocalCache) {
        scheduleBootstrapSync = this.hasQueuedLocalWork() || !this.syncMeta.lastSyncAt;
      } else {
        await this.runSync(syncOptions);
      }
    }

    this.bindAutoSyncTriggers();

    if (scheduleBootstrapSync) {
      this.scheduleSync("bootstrap", {
        delayMs: DEFAULT_SCHEDULE_DELAY_MS,
        silent: true,
        force: !this.syncMeta.lastSyncAt,
      });
    }

    return settings || {};
  };

  SyncedEmbryoRepository.prototype.ready = async function () {
    await this.readyPromise;
  };

  SyncedEmbryoRepository.prototype.getSyncState = function () {
    const pendingRecords = this.syncMeta.queue.length;
    const pendingCount = pendingRecords + countDerivedRefreshTargets(this.syncMeta.pendingDerivedRefresh);
    const registrationConflict = Object.values(this.syncMeta.registrationConflicts)[0] || null;
    const lastError = this.syncMeta.lastError || this.manualRevisionCheckError || registrationConflict;
    const confirming = this.publishingClinicRevisions.size > 0;
    const syncing = this.syncMeta.syncing || confirming || Boolean(this.manualRevisionCheck);
    let state = "synced";

    if (syncing) {
      state = "syncing";
    } else if (lastError) {
      state = "error";
    } else if (pendingCount > 0) {
      state = "pending";
    } else if (!this.syncMeta.networkOnline) {
      state = "offline";
    }

    return {
      state,
      pendingCount,
      pendingRecords,
      activity: confirming ? "confirming" : this.interruptRemoteSnapshotRead ? "refreshing"
        : this.manualRevisionCheck ? "checking" : null,
      lastSyncAt: this.syncMeta.lastSyncAt,
      lastError,
      registrationConflict,
      networkOnline: this.syncMeta.networkOnline,
      syncing,
      deviceId: this.syncMeta.deviceId,
    };
  };

  SyncedEmbryoRepository.prototype.hasQueuedLocalWork = function () {
    return this.syncMeta.queue.length > 0 || hasDerivedRefreshTargets(this.syncMeta.pendingDerivedRefresh);
  };

  SyncedEmbryoRepository.prototype.emitSyncState = function () {
    const syncState = this.getSyncState();

    this.listeners.forEach((listener) => {
      try {
        listener(syncState);
      } catch (error) {
        console.error(error);
      }
    });
  };

  SyncedEmbryoRepository.prototype.subscribeSyncState = function (listener) {
    if (typeof listener !== "function") {
      return function () {};
    }

    this.listeners.push(listener);
    listener(this.getSyncState());

    return () => {
      this.listeners = this.listeners.filter((current) => current !== listener);
    };
  };

  SyncedEmbryoRepository.prototype.emitDataChange = function (payload) {
    this.dataListeners.forEach((listener) => {
      try {
        listener(payload || {});
      } catch (error) {
        console.error(error);
      }
    });
  };

  SyncedEmbryoRepository.prototype.subscribeDataChange = function (listener) {
    if (typeof listener !== "function") {
      return function () {};
    }

    this.dataListeners.push(listener);

    return () => {
      this.dataListeners = this.dataListeners.filter((current) => current !== listener);
    };
  };

  SyncedEmbryoRepository.prototype.persistState = async function ({ required = false } = {}) {
    try {
      await this.stateStore.save({
        version: STATE_VERSION,
        store: deepClone(this.local.store),
        sync: deepClone(this.syncMeta),
      }, { required });
    } catch (error) {
      if (required) {
        throw error;
      }
      console.warn("Local synced repository state could not be persisted.", error);
    }
  };

  SyncedEmbryoRepository.prototype.enqueue = function (action, entityType, entityId, { registration = false, restore = null } = {}) {
    const queueKey = buildEntityKey(entityType, entityId);
    const nextEntry = createQueueEntry(action, entityType, entityId);
    if (action === "upsert" && entityType === "animal") {
      const previous = this.syncMeta.queue.find((entry) => entry.entityId === entityId && entry.entityType === "animal");
      if (restore || (previous && previous.restore)) {
        nextEntry.restore = restore || previous.restore;
      } else if (registration || (previous && isAnimalRegistration(previous))) {
        nextEntry.registration = true;
      }
    }

    this.syncMeta.queue = this.syncMeta.queue.filter((entry) => {
      return buildEntityKey(entry.entityType, entry.entityId) !== queueKey;
    });
    this.syncMeta.queue.push(nextEntry);
    if (entityType === "animal") {
      delete this.syncMeta.registrationConflicts[entityId];
    }
    this.syncMeta.lastError = null;
    this.emitSyncState();
  };

  SyncedEmbryoRepository.prototype.clearEntityTombstone = function (entityType, entityId) {
    delete this.syncMeta.tombstones[buildEntityKey(entityType, entityId)];
  };

  SyncedEmbryoRepository.prototype.storeTombstone = function (tombstone) {
    if (!tombstone || !tombstone.key) {
      return;
    }

    this.syncMeta.tombstones[tombstone.key] = deepClone(tombstone);
    if (tombstone.entityType === "animal") {
      delete this.syncMeta.registrationConflicts[tombstone.entityId];
    }
    this.syncMeta.queue = this.syncMeta.queue.filter((entry) => {
      return buildEntityKey(entry.entityType, entry.entityId) !== tombstone.key;
    });
    this.syncMeta.lastError = null;
    this.emitSyncState();
  };

  SyncedEmbryoRepository.prototype.hasCurrentRemoteSnapshot = function (reason) {
    return (
      isPassiveSyncReason(reason) &&
      this.remoteMarkerListening &&
      Boolean(this.syncMeta.lastSyncAt) &&
      this.lastObservedRemoteRevision === this.syncMeta.lastRemoteRevision
    );
  };

  SyncedEmbryoRepository.prototype.shouldSkipPassiveSync = function (reason) {
    return this.hasCurrentRemoteSnapshot(reason) && !this.hasQueuedLocalWork() && !this.syncMeta.lastError;
  };

  SyncedEmbryoRepository.prototype.scheduleSync = function () {
    const scheduleOptions = resolveScheduleOptions(arguments[0], arguments[1], arguments[2]);

    if (!this.remote || !this.syncMeta.networkOnline) {
      return;
    }

    if (!scheduleOptions.force && this.shouldSkipPassiveSync(scheduleOptions.reason)) {
      return;
    }

    const nextDueAt = Date.now() + scheduleOptions.delayMs;
    // Keep a required refresh even if a passive timer was already queued earlier.
    this.syncTimerForced = this.syncTimerForced || scheduleOptions.force;

    if (this.syncTimer && this.syncTimerDueAt && this.syncTimerDueAt <= nextDueAt) {
      return;
    }

    clearTimeout(this.syncTimer);
    this.syncTimerDueAt = nextDueAt;
    this.syncTimer = setTimeout(() => {
      const force = this.syncTimerForced;
      this.syncTimer = null;
      this.syncTimerDueAt = 0;
      this.syncTimerForced = false;

      if (!force && this.shouldSkipPassiveSync(scheduleOptions.reason)) {
        return;
      }

      if (!force && this.hasCurrentRemoteSnapshot(scheduleOptions.reason) && this.hasQueuedLocalWork()) {
        this.flushQueuedLocalChanges({ reason: scheduleOptions.reason }).catch((error) => {
          console.error(error);
        });
        return;
      }

      this.runSync({
        reason: scheduleOptions.reason,
        silent: scheduleOptions.silent,
      }).catch((error) => {
        console.error(error);
      });
    }, scheduleOptions.delayMs);
  };

  SyncedEmbryoRepository.prototype.bindAutoSyncTriggers = function () {
    if (!this.remote || this.autoSyncBound) {
      return;
    }

    this.autoSyncBound = true;

    if (typeof window !== "undefined" && this.syncOnWindowFocus) {
      this.handleWindowFocus = () => {
        this.scheduleSync("window-focus", {
          delayMs: FOREGROUND_SCHEDULE_DELAY_MS,
          silent: true,
        });
      };
      window.addEventListener("focus", this.handleWindowFocus);
    }

    if (typeof document !== "undefined" && this.syncOnVisibility) {
      this.handleVisibilityChange = () => {
        if (document.visibilityState === "visible") {
          this.scheduleSync("visibility-visible", {
            delayMs: FOREGROUND_SCHEDULE_DELAY_MS,
            silent: true,
          });
        }
      };
      document.addEventListener("visibilitychange", this.handleVisibilityChange);
    }

    if (typeof this.remote.subscribeClinicSyncMarker === "function") {
      this.remoteMarkerListening = true;
      this.remoteMarkerUnsubscribe = this.remote.subscribeClinicSyncMarker(this.defaultClinicId, (marker) => {
        if (!marker) {
          return;
        }

        if (marker.revision && !this.publishingClinicRevisions.has(marker.revision) &&
            marker.revision !== this.lastPublishedClinicRevision) {
          const lastKnownRevision = this.syncMeta.lastRemoteRevision || this.lastObservedRemoteRevision;
          const isOwnRevision = marker.deviceId && marker.deviceId === this.syncMeta.deviceId;
          const isAlreadySynced = marker.revision === this.syncMeta.lastRemoteRevision;

          this.lastObservedRemoteRevision = marker.revision;

          if (!isAlreadySynced && marker.revision !== lastKnownRevision) {
            this.scheduleSync("remote-revision", {
              delayMs: FOREGROUND_SCHEDULE_DELAY_MS,
              silent: true,
              force: !isOwnRevision,
            });
          }
        }
      });
    }

    if (isFinitePositiveNumber(this.pollIntervalMs)) {
      this.pullTimer = setInterval(() => {
        if (typeof document !== "undefined" && document.visibilityState === "hidden") {
          return;
        }

        this.scheduleSync("poll", {
          delayMs: DEFAULT_SCHEDULE_DELAY_MS,
          silent: true,
        });
      }, this.pollIntervalMs);
    }
  };

  SyncedEmbryoRepository.prototype.dispose = function () {
    clearTimeout(this.syncTimer);
    this.syncTimer = null;
    this.syncTimerDueAt = 0;
    this.syncTimerForced = false;
    clearTimeout(this.localFlushTimer);
    this.localFlushTimer = null;
    this.localFlushTimerDueAt = 0;
    clearInterval(this.pullTimer);
    this.pullTimer = null;

    if (typeof this.networkUnsubscribe === "function") {
      this.networkUnsubscribe();
      this.networkUnsubscribe = null;
    }

    if (typeof this.remoteMarkerUnsubscribe === "function") {
      this.remoteMarkerUnsubscribe();
      this.remoteMarkerUnsubscribe = null;
    }

    this.remoteMarkerListening = false;

    if (typeof window !== "undefined" && this.handleWindowFocus) {
      window.removeEventListener("focus", this.handleWindowFocus);
      this.handleWindowFocus = null;
    }

    if (typeof document !== "undefined" && this.handleVisibilityChange) {
      document.removeEventListener("visibilitychange", this.handleVisibilityChange);
      this.handleVisibilityChange = null;
    }
  };

  SyncedEmbryoRepository.prototype.markPendingRecord = function (entityType, payload) {
    const nextPayload = deepClone(payload || {});
    const timestamp = nowIso();

    nextPayload.updatedAt = timestamp;
    nextPayload.updatedBy = nextPayload.updatedBy || "demo_user";
    nextPayload.deviceId = this.syncMeta.deviceId;
    nextPayload.syncStatus = STATUS_PENDING;

    if (!nextPayload.createdAt) {
      nextPayload.createdAt = timestamp;
    }

    if (entityType === "pregnancyCheck") {
      nextPayload.clinicId = nextPayload.clinicId || this.defaultClinicId;
    }

    return nextPayload;
  };

  SyncedEmbryoRepository.prototype.touchLocalVisit = async function (clinicId, animalId, visitId) {
    animalId = this.resolveAnimalId(clinicId, animalId);
    const currentVisit = await this.local.getVisit(clinicId, animalId, visitId);
    const visitPayload = this.markPendingRecord("visit", currentVisit);

    await this.local.saveVisit(clinicId, animalId, visitPayload);
    this.clearEntityTombstone("visit", visitId);
    this.enqueue("upsert", "visit", visitId);
  };

  SyncedEmbryoRepository.prototype.collectSessionDeleteTombstones = function (clinicId, sessionId, deleteAnimals) {
    const clinicNode = this.local.ensureClinicNode(clinicId);
    const tombstones = [];
    const sessionRecord = clinicNode.sessions[sessionId];

    if (sessionRecord) {
      tombstones.push(
        createTombstone("session", sessionId, {
          clinicId,
          updatedBy: "demo_user",
          deviceId: this.syncMeta.deviceId,
        })
      );
    }

    Object.keys(clinicNode.animals || {}).forEach((animalId) => {
      const animalNode = clinicNode.animals[animalId];
      const animalBelongsToSession = (animalNode.record.sessionId || app.domain.modelUtils.UNASSIGNED_SESSION_ID) === sessionId;

      if (deleteAnimals && animalBelongsToSession) {
        tombstones.push(
          createTombstone("animal", animalId, {
            clinicId,
            updatedBy: "demo_user",
            deviceId: this.syncMeta.deviceId,
          })
        );
        return;
      }

      Object.keys(animalNode.visits || {}).forEach((visitId) => {
        const visitRecord = animalNode.visits[visitId].record;
        const visitBelongsToSession = (visitRecord.sessionId || app.domain.modelUtils.UNASSIGNED_SESSION_ID) === sessionId;

        if (animalBelongsToSession || visitBelongsToSession) {
          tombstones.push(
            createTombstone("visit", visitId, {
              clinicId,
              animalId,
              visitId,
              updatedBy: "demo_user",
              deviceId: this.syncMeta.deviceId,
            })
          );
        }
      });
    });

    return tombstones;
  };

  SyncedEmbryoRepository.prototype.loadRemoteTombstones = async function () {
    if (!this.remote || typeof this.remote.listSyncTombstones !== "function") {
      return {};
    }

    const tombstones = await this.remote.listSyncTombstones(this.defaultClinicId);
    const output = {};

    (tombstones || []).forEach((tombstone) => {
      if (tombstone && tombstone.key) {
        output[tombstone.key] = deepClone(tombstone);
      }
    });

    return output;
  };

  SyncedEmbryoRepository.prototype.scheduleQueuedLocalChangesFlush = function (options) {
    const settings = options || {};

    if (!this.remote || !this.syncMeta.networkOnline || !this.hasQueuedLocalWork()) {
      return;
    }

    const delayMs = Number.isFinite(Number(settings.delayMs)) ? Math.max(0, Number(settings.delayMs)) : FOREGROUND_SCHEDULE_DELAY_MS;
    const nextDueAt = Date.now() + delayMs;

    if (this.localFlushTimer && this.localFlushTimerDueAt && this.localFlushTimerDueAt <= nextDueAt) {
      return;
    }

    clearTimeout(this.localFlushTimer);
    this.localFlushTimerDueAt = nextDueAt;
    this.localFlushTimer = setTimeout(() => {
      this.localFlushTimer = null;
      this.localFlushTimerDueAt = 0;
      this.flushQueuedLocalChanges({
        reason: settings.reason || "local-change",
      }).catch((error) => {
        console.error(error);
      });
    }, delayMs);
  };

  SyncedEmbryoRepository.prototype.removeQueueEntry = function (entry) {
    if (!entry || !entry.id) {
      return;
    }

    this.syncMeta.queue = this.syncMeta.queue.filter((currentEntry) => currentEntry.id !== entry.id);
  };

  SyncedEmbryoRepository.prototype.getQueuedLocalRecord = function (entry) {
    const clinicNode = getClinicNodeFromStore(this.local.store, this.defaultClinicId);

    if (!entry || !clinicNode) {
      return null;
    }

    if (entry.entityType === "session") {
      return clinicNode.sessions && clinicNode.sessions[entry.entityId] ? deepClone(clinicNode.sessions[entry.entityId]) : null;
    }

    if (entry.entityType === "animal") {
      const animalNode = clinicNode.animals && clinicNode.animals[entry.entityId];
      return animalNode ? deepClone(animalNode.record) : null;
    }

    if (entry.entityType === "visit") {
      return findLocalVisitRecord(this.local.store, this.defaultClinicId, entry.entityId);
    }

    if (entry.entityType === "pregnancyCheck") {
      return findLocalPregnancyCheckRecord(this.local.store, this.defaultClinicId, entry.entityId);
    }

    return null;
  };

  SyncedEmbryoRepository.prototype.getRemoteTombstone = async function (entityKey) {
    if (!this.remote || !entityKey) {
      return null;
    }

    if (typeof this.remote.getSyncTombstone === "function") {
      return this.remote.getSyncTombstone(this.defaultClinicId, entityKey);
    }

    if (typeof this.remote.listSyncTombstones !== "function") {
      return null;
    }

    const tombstones = await this.remote.listSyncTombstones(this.defaultClinicId);
    return (tombstones || []).find((tombstone) => tombstone && tombstone.key === entityKey) || null;
  };

  SyncedEmbryoRepository.prototype.getRemoteRecordForQueueEntry = async function (entry, localRecord, localTombstone) {
    if (!this.remote || !entry) {
      return null;
    }

    try {
      if (entry.entityType === "session") {
        return await this.remote.getSession(this.defaultClinicId, entry.entityId);
      }

      if (entry.entityType === "animal") {
        return await this.remote.getAnimal(this.defaultClinicId, entry.entityId);
      }

      if (entry.entityType === "visit") {
        const animalId = (localRecord && localRecord.animalId) || (localTombstone && localTombstone.animalId);
        return animalId ? await this.remote.getVisit(this.defaultClinicId, animalId, entry.entityId) : null;
      }

      if (entry.entityType === "pregnancyCheck") {
        const animalId = (localRecord && localRecord.animalId) || (localTombstone && localTombstone.animalId);

        if (!animalId) {
          return null;
        }

        const checks = await this.remote.listPregnancyChecks(this.defaultClinicId, animalId);
        return (checks || []).find((check) => check && check.id === entry.entityId) || null;
      }
    } catch (error) {
      return null;
    }

    return null;
  };

  SyncedEmbryoRepository.prototype.addPendingDerivedRefresh = function (targets) {
    const currentTargets = normalizeDerivedRefreshTargets(this.syncMeta.pendingDerivedRefresh);

    mergeDerivedRefreshTargets(currentTargets, targets);
    this.syncMeta.pendingDerivedRefresh = currentTargets;
  };

  SyncedEmbryoRepository.prototype.removePendingDerivedRefresh = function (targets) {
    const normalizedTargets = normalizeDerivedRefreshTargets(targets);
    const currentTargets = normalizeDerivedRefreshTargets(this.syncMeta.pendingDerivedRefresh);

    this.syncMeta.pendingDerivedRefresh = {
      animalIds: currentTargets.animalIds.filter((animalId) => normalizedTargets.animalIds.indexOf(animalId) < 0),
      sessionIds: currentTargets.sessionIds.filter((sessionId) => normalizedTargets.sessionIds.indexOf(sessionId) < 0),
    };
  };

  SyncedEmbryoRepository.prototype.flushPendingDerivedRefresh = async function () {
    const targets = normalizeDerivedRefreshTargets(this.syncMeta.pendingDerivedRefresh);

    if (!hasDerivedRefreshTargets(targets)) {
      return false;
    }

    if (!this.remote) {
      return false;
    }

    if (typeof this.remote.recomputeAnimalRollup !== "function" || typeof this.remote.recomputeSessionsDateRange !== "function") {
      this.removePendingDerivedRefresh(targets);
      return false;
    }

    for (let index = 0; index < targets.animalIds.length; index += 1) {
      await this.remote.recomputeAnimalRollup(this.defaultClinicId, targets.animalIds[index]);
    }

    await this.remote.recomputeSessionsDateRange(this.defaultClinicId, targets.sessionIds);
    this.removePendingDerivedRefresh(targets);
    return true;
  };

  SyncedEmbryoRepository.prototype.deleteRemoteAnimalForTombstone = async function (tombstone) {
    const options = tombstone.sessionId ? { sessionId: tombstone.sessionId } : undefined;
    if (options && typeof this.remote.deleteScopedAnimalRecord === "function") {
      await this.remote.deleteScopedAnimalRecord(this.defaultClinicId, tombstone.entityId, options.sessionId);
      this.addPendingDerivedRefresh({ sessionIds: [options.sessionId] });
    } else {
      await this.remote.deleteAnimal(this.defaultClinicId, tombstone.entityId, options);
    }
  };

  SyncedEmbryoRepository.prototype.pushQueuedDelete = async function (entry, localTombstone, remoteRecord, remoteTombstone) {
    const tombstoneTimestamp = getTombstoneUpdatedAt(localTombstone);

    if (remoteRecord && getRecordUpdatedAt(remoteRecord) > tombstoneTimestamp) {
      return {
        conflict: true,
      };
    }

    let remoteChanged = false;

    const scopedAnimalDelete = entry.entityType === "animal" && localTombstone.sessionId && remoteRecord;
    if (scopedAnimalDelete) {
      try {
        await this.deleteRemoteAnimalForTombstone(localTombstone);
        remoteChanged = true;
      } catch (error) {
        if (error.code === "animal-deletion-outside-session") {
          return { conflict: true };
        }
        throw error;
      }
    } else if (!remoteRecord && entry.entityType === "animal" && localTombstone.sessionId &&
        typeof this.remote.deleteScopedAnimalRecord === "function") {
      // Recover the range update if the deletion completed before the queue entry was acknowledged.
      this.addPendingDerivedRefresh({ sessionIds: [localTombstone.sessionId] });
    }

    if (!remoteTombstone || getTombstoneUpdatedAt(remoteTombstone) < tombstoneTimestamp) {
      await this.remote.upsertSyncTombstone(this.defaultClinicId, localTombstone);
      remoteChanged = true;
    }

    if (remoteRecord && !scopedAnimalDelete) {
      if (entry.entityType === "session") {
        return {
          conflict: true,
        };
      }

      if (entry.entityType === "animal") {
        await this.remote.deleteAnimal(this.defaultClinicId, entry.entityId);
        remoteChanged = true;
      } else if (entry.entityType === "visit") {
        await this.remote.deleteVisit(this.defaultClinicId, remoteRecord.animalId || localTombstone.animalId, entry.entityId);
        remoteChanged = true;
      } else {
        return {
          conflict: true,
        };
      }
    }

    this.removeQueueEntry(entry);
    return {
      remoteChanged,
    };
  };

  SyncedEmbryoRepository.prototype.pushQueuedUpsert = async function (entry, localRecord, remoteRecord, remoteTombstone) {
    const localTimestamp = getRecordUpdatedAt(localRecord);

    if (remoteRecord && recordsMatchAfterSync(localRecord, remoteRecord)) {
      const derivedRefresh = createDerivedRefreshTargets();

      if (entry.entityType === "visit" && typeof this.remote.saveVisitRecord === "function") {
        addDerivedRefreshForVisit(derivedRefresh, localRecord, remoteRecord);
      }

      markLocalRecordSynced(this.local.store, this.defaultClinicId, entry.entityType, entry.entityId);
      this.removeQueueEntry(entry);
      return {
        remoteChanged: false,
        derivedRefresh,
      };
    }

    if (remoteTombstone && getTombstoneUpdatedAt(remoteTombstone) >= localTimestamp) {
      return {
        conflict: true,
      };
    }

    if (remoteRecord && getRecordUpdatedAt(remoteRecord) >= localTimestamp) {
      return {
        conflict: true,
      };
    }

    let upsertResult = null;

    if (entry.entityType === "session") {
      await this.upsertRemoteSession(localRecord);
    } else if (entry.entityType === "animal") {
      await this.upsertRemoteAnimal(localRecord, entry.restore);
    } else if (entry.entityType === "visit") {
      upsertResult = await this.upsertRemoteVisit(localRecord, {
        previousRecord: remoteRecord,
      });
    } else if (entry.entityType === "pregnancyCheck") {
      await this.upsertRemotePregnancyCheck(localRecord);
    } else {
      return {
        conflict: true,
      };
    }

    markLocalRecordSynced(this.local.store, this.defaultClinicId, entry.entityType, entry.entityId);
    this.removeQueueEntry(entry);
    return {
      remoteChanged: true,
      derivedRefresh: upsertResult && upsertResult.derivedRefresh,
    };
  };

  SyncedEmbryoRepository.prototype.pushQueueEntryToRemote = async function (entry) {
    const currentEntry = this.syncMeta.queue.find((queuedEntry) => queuedEntry.id === entry.id);

    if (!currentEntry) {
      return {
        remoteChanged: false,
      };
    }

    const entityKey = buildEntityKey(entry.entityType, entry.entityId);
    const localTombstone = this.syncMeta.tombstones[entityKey] || null;
    const localRecord = entry.action === "upsert" ? this.getQueuedLocalRecord(entry) : null;
    const remoteRecord = await this.getRemoteRecordForQueueEntry(entry, localRecord, localTombstone);
    const remoteTombstone = await this.getRemoteTombstone(entityKey);

    if (entry.action === "delete") {
      if (!localTombstone) {
        this.removeQueueEntry(entry);
        return {
          remoteChanged: false,
        };
      }

      return this.pushQueuedDelete(entry, localTombstone, remoteRecord, remoteTombstone);
    }

    if (!localRecord) {
      this.removeQueueEntry(entry);
      return {
        remoteChanged: false,
      };
    }

    return this.pushQueuedUpsert(entry, localRecord, remoteRecord, remoteTombstone);
  };

  SyncedEmbryoRepository.prototype.flushQueuedLocalChanges = async function (options) {
    const settings = options || {};

    if (!this.remote || !this.syncMeta.networkOnline) {
      this.emitSyncState();
      return this.getSyncState();
    }

    if (this.localFlushPromise) {
      return this.localFlushPromise;
    }

    const beforeFullSync = settings.beforeFullSync === true;
    const hasRegistrations = this.hasAnimalRegistrationsToSync(beforeFullSync);
    let resumeRemoteRefresh = false;
    if (hasRegistrations && this.syncPromise && !beforeFullSync) {
      if (!this.interruptRemoteSnapshotRead) {
        return this.syncPromise.then(() => this.flushQueuedLocalChanges(settings));
      }
      // Only interrupt the read phase; remote writes must finish before changing animal IDs.
      this.interruptRemoteSnapshotRead();
      resumeRemoteRefresh = true;
    }

    if (!hasRegistrations && !this.hasQueuedLocalWork()) {
      this.emitSyncState();
      return this.getSyncState();
    }

    this.flushingAnimalRegistrations = hasRegistrations;
    this.syncMeta.syncing = true;
    this.syncMeta.lastError = null;
    this.manualRevisionCheckError = null;
    this.emitSyncState();

    this.localFlushPromise = (async () => {
      let remoteChanged = false;
      let needsFullSync = false;
      let adoptedRegistration = false;

      try {
        if (hasRegistrations) {
          if (this.registrationNeedsPersistence) {
            await this.persistState({ required: true });
            this.registrationNeedsPersistence = false;
          }
          const registrations = await this.reconcileAnimalRegistrations(beforeFullSync);
          remoteChanged = registrations.remoteChanged;
          adoptedRegistration = registrations.adoptedRegistration;
        }

        const draftIds = this.getRegistrationDraftIds();
        const entries = this.syncMeta.queue.filter((entry) => !this.isRegistrationDraftEntry(entry, draftIds));

        for (let index = 0; index < entries.length; index += 1) {
          const result = await this.pushQueueEntryToRemote(entries[index]);
          remoteChanged = remoteChanged || Boolean(result && result.remoteChanged);
          needsFullSync = needsFullSync || Boolean(result && result.conflict);
          if (result && result.derivedRefresh) {
            this.addPendingDerivedRefresh(result.derivedRefresh);
          }
          this.emitSyncState();
        }

        if (!needsFullSync && hasDerivedRefreshTargets(this.syncMeta.pendingDerivedRefresh)) {
          await this.persistState();
          const derivedChanged = await this.flushPendingDerivedRefresh();
          remoteChanged = remoteChanged || derivedChanged;
          this.emitSyncState();
        }

        if (remoteChanged && typeof this.remote.touchClinicSyncMarker === "function") {
          const observedBeforeWrite = this.lastObservedRemoteRevision;
          const alreadyCurrent = observedBeforeWrite === this.syncMeta.lastRemoteRevision;
          const marker = await this.publishClinicSyncMarker();

          if (marker && marker.syncRevision && this.lastObservedRemoteRevision === observedBeforeWrite) {
            this.lastObservedRemoteRevision = marker.syncRevision;
            if (alreadyCurrent) {
              this.syncMeta.lastRemoteRevision = marker.syncRevision;
            }
          }
        }

        await this.persistState();

        if (needsFullSync && !beforeFullSync) {
          this.scheduleSync("conflict-reconcile", {
            delayMs: FOREGROUND_SCHEDULE_DELAY_MS,
            silent: false,
            force: true,
          });
        } else if (!needsFullSync && !beforeFullSync) {
          if (adoptedRegistration || resumeRemoteRefresh) {
            this.scheduleSync("registration-history", {
              delayMs: FOREGROUND_SCHEDULE_DELAY_MS,
              silent: true,
              force: true,
            });
          }
          if (this.hasAnimalRegistrationsToSync() ||
              this.syncMeta.queue.some((entry) => !this.isRegistrationDraftEntry(entry, draftIds))) {
            this.scheduleQueuedLocalChangesFlush({
              reason: settings.reason || "local-change",
              delayMs: FOREGROUND_SCHEDULE_DELAY_MS,
            });
          }
        }

        return this.getSyncState();
      } catch (error) {
        this.syncMeta.lastError = stringifyError(error);
        await this.persistState();
        this.emitSyncState();
        throw error;
      } finally {
        this.flushingAnimalRegistrations = false;
        this.localFlushPromise = null;

        if (!this.syncPromise) {
          this.syncMeta.syncing = false;
        }

        this.emitSyncState();
      }
    })();

    return this.localFlushPromise;
  };

  SyncedEmbryoRepository.prototype.upsertRemoteSession = async function (sessionRecord) {
    try {
      await this.remote.getSession(this.defaultClinicId, sessionRecord.id);
      await this.remote.updateSession(sessionRecord.id, sessionRecord, {
        clinicId: this.defaultClinicId,
      });
    } catch (error) {
      await this.remote.createSession(sessionRecord);
    }
  };

  SyncedEmbryoRepository.prototype.upsertRemoteAnimal = async function (animalRecord, restore) {
    if (restore && restore.slot === repositories.animalSessionCodeKey(animalRecord)) {
      return this.remote.restoreAnimalRecord(animalRecord, restore.peerIds);
    }
    try {
      await this.remote.getAnimal(this.defaultClinicId, animalRecord.id);
    } catch (error) {
      if (!/^Animal not found:/.test(error.message || "")) {
        throw error;
      }
      return this.remote.createAnimal(animalRecord);
    }
    return this.remote.updateAnimal(animalRecord.id, animalRecord, { clinicId: this.defaultClinicId });
  };

  SyncedEmbryoRepository.prototype.resolveAnimalId = function (clinicId, animalId) {
    const aliases = this.syncMeta.animalAliases;
    return (clinicId || this.defaultClinicId) === this.defaultClinicId && Object.prototype.hasOwnProperty.call(aliases, animalId)
      ? aliases[animalId]
      : animalId;
  };

  SyncedEmbryoRepository.prototype.getAnimalRegistrationConflict = function (animalId) {
    return Object.prototype.hasOwnProperty.call(this.syncMeta.registrationConflicts, animalId)
      ? this.syncMeta.registrationConflicts[animalId]
      : null;
  };

  SyncedEmbryoRepository.prototype.hasAnimalRegistrationsToSync = function (retryConflicts = false) {
    return typeof this.remote.registerAnimal === "function" &&
      (this.registrationNeedsPersistence || this.syncMeta.queue.some((entry) =>
        isAnimalRegistration(entry) && (retryConflicts || !this.syncMeta.registrationConflicts[entry.entityId])));
  };

  SyncedEmbryoRepository.prototype.getRegistrationDraftIds = function () {
    return new Set(this.remote && typeof this.remote.registerAnimal === "function"
      ? this.syncMeta.queue.filter(isAnimalRegistration).map((entry) => entry.entityId)
      : []);
  };

  SyncedEmbryoRepository.prototype.isRegistrationDraftEntry = function (entry, draftIds) {
    if (entry.entityType === "animal") {
      return draftIds.has(entry.entityId);
    }
    if (!draftIds.size || (entry.entityType !== "visit" && entry.entityType !== "pregnancyCheck")) {
      return false;
    }
    const record = this.getQueuedLocalRecord(entry) || this.syncMeta.tombstones[buildEntityKey(entry.entityType, entry.entityId)];
    return Boolean(record && draftIds.has(record.animalId));
  };

  SyncedEmbryoRepository.prototype.assertAnimalNotRegistering = function (animalId) {
    if (this.registeringAnimals.has(animalId)) {
      throw new Error("Anagrafica in sincronizzazione: riprova tra poco. Le visite restano disponibili.");
    }
  };

  SyncedEmbryoRepository.prototype.ensureRegistrationSession = async function (clinicNode, animal) {
    const clinicId = this.defaultClinicId;
    const sessionId = getRecordSessionId(animal);
    try {
      await this.remote.getSession(clinicId, sessionId);
    } catch (error) {
      if (!/^Session not found:/.test(error.message || "")) {
        throw error;
      }
      const session = clinicNode.sessions[sessionId];
      const pendingSession = this.syncMeta.queue.some((entry) =>
        entry.entityType === "session" && entry.entityId === sessionId && entry.action === "upsert");
      if (!pendingSession || !session || await this.getRemoteTombstone(buildEntityKey("session", sessionId))) {
        throw repositories.animalIdentityConflict(animal, "sessione non piu disponibile sul server");
      }
      await this.upsertRemoteSession(normalizeSyncedRecord(session));
    }
  };

  SyncedEmbryoRepository.prototype.adoptAnimalRegistration = function (clinicNode, source, canonical) {
    repositories.assertCompatibleAnimalIdentity(source.record, canonical);
    const canonicalNode = clinicNode.animals[canonical.id] || createAnimalNode(normalizeSyncedRecord(canonical));
    repositories.assertCompatibleAnimalIdentity(source.record, canonicalNode.record);

    if (Object.keys(source.visits).some((id) => Object.prototype.hasOwnProperty.call(canonicalNode.visits, id)) ||
        Object.keys(source.pregnancyChecks).some((id) => Object.prototype.hasOwnProperty.call(canonicalNode.pregnancyChecks, id))) {
      throw repositories.animalIdentityConflict(source.record, "identificativo visita o controllo gia presente; verifica necessaria");
    }

    Object.entries(source.visits).forEach(([id, visit]) => {
      visit.record.animalId = canonical.id;
      [...Object.values(visit.attachments), ...Object.values(visit.events)].forEach((record) => {
        if (record.animalId === source.record.id) {
          record.animalId = canonical.id;
        }
      });
      canonicalNode.visits[id] = visit;
    });
    Object.entries(source.pregnancyChecks).forEach(([id, check]) => {
      check.animalId = canonical.id;
      canonicalNode.pregnancyChecks[id] = check;
    });
    clinicNode.animals[canonical.id] = canonicalNode;
    delete clinicNode.animals[source.record.id];
    this.syncMeta.animalAliases[source.record.id] = canonical.id;
  };

  SyncedEmbryoRepository.prototype.reconcileAnimalRegistrations = async function (retryConflicts) {
    const entries = this.syncMeta.queue.filter((entry) =>
      isAnimalRegistration(entry) && (retryConflicts || !this.syncMeta.registrationConflicts[entry.entityId]));
    let remoteChanged = false;
    let adoptedRegistration = false;

    for (const entry of entries) {
      if (!this.syncMeta.queue.includes(entry)) {
        continue;
      }
      const clinicNode = getClinicNodeFromStore(this.local.store, this.defaultClinicId);
      const source = clinicNode && clinicNode.animals[entry.entityId];
      if (!source) {
        this.removeQueueEntry(entry);
        delete this.syncMeta.registrationConflicts[entry.entityId];
        continue;
      }

      this.registeringAnimals.add(entry.entityId);
      try {
        await this.ensureRegistrationSession(clinicNode, source.record);
        const result = await this.remote.registerAnimal(normalizeSyncedRecord(source.record));
        remoteChanged = result.created || remoteChanged;
        const changedOwner = result.animal.id !== entry.entityId;

        if (changedOwner) {
          if (this.syncMeta.queue.some((queued) =>
            queued.entityType === "animal" && queued.action === "delete" && queued.entityId === result.animal.id)) {
            throw repositories.animalIdentityConflict(source.record, "anagrafica corrispondente in attesa di eliminazione");
          }
          this.adoptAnimalRegistration(clinicNode, source, result.animal);
          this.removeQueueEntry(entry);
          adoptedRegistration = true;
        } else {
          delete entry.registration;
        }

        this.registrationNeedsPersistence = true;
        if (changedOwner) {
          this.emitDataChange({ reason: "animal-registration", animalAliases: { [entry.entityId]: result.animal.id } });
        }

        delete this.syncMeta.registrationConflicts[entry.entityId];
        // Commit the new owner and the pending children together before sending any visit.
        await this.persistState({ required: true });
        this.registrationNeedsPersistence = false;
      } catch (error) {
        if (error.code !== "animal-identity-conflict") {
          throw error;
        }
        this.syncMeta.registrationConflicts[entry.entityId] = error.message;
      } finally {
        this.registeringAnimals.delete(entry.entityId);
      }
    }

    return { remoteChanged, adoptedRegistration };
  };

  SyncedEmbryoRepository.prototype.upsertRemoteVisit = async function (visitRecord, options) {
    const settings = options || {};
    const visitPayload = getVisitPayloadWithoutRelations(visitRecord);
    visitPayload.syncStatus = STATUS_SYNCED;
    const derivedRefresh = createDerivedRefreshTargets();
    const canSaveLightweight = typeof this.remote.saveVisitRecord === "function";
    const replaceRelations = settings.replaceRelations !== false;
    const canSaveAtomically = replaceRelations && typeof this.remote.saveVisitWithRelations === "function";

    if (canSaveAtomically) {
      await this.remote.saveVisitWithRelations(this.defaultClinicId, visitRecord.animalId, visitPayload, {
        attachments: visitRecord.attachments,
        events: visitRecord.events,
        previousRecord: settings.previousRecord,
      });
    } else if (canSaveLightweight) {
      await this.remote.saveVisitRecord(this.defaultClinicId, visitRecord.animalId, visitPayload);
    } else {
      await this.remote.saveVisit(this.defaultClinicId, visitRecord.animalId, visitPayload);
    }

    if (canSaveAtomically || canSaveLightweight) {
      addDerivedRefreshForVisit(derivedRefresh, visitRecord, settings.previousRecord);
    }

    if (!replaceRelations || canSaveAtomically) {
      return { derivedRefresh };
    }

    if (typeof this.remote.replaceVisitAttachments === "function") {
      await this.remote.replaceVisitAttachments(
        this.defaultClinicId,
        visitRecord.animalId,
        visitRecord.id,
        visitRecord.attachments || []
      );
    }

    if (typeof this.remote.replaceProtocolEvents === "function") {
      await this.remote.replaceProtocolEvents(
        this.defaultClinicId,
        visitRecord.animalId,
        visitRecord.id,
        visitRecord.events || []
      );
    }

    return {
      derivedRefresh,
    };
  };

  SyncedEmbryoRepository.prototype.upsertRemotePregnancyCheck = async function (pregnancyCheck) {
    await this.remote.savePregnancyCheck(this.defaultClinicId, pregnancyCheck.animalId, pregnancyCheck);
  };

  SyncedEmbryoRepository.prototype.applyMergedSnapshotToRemote = async function (
    remoteSnapshot,
    mergedSnapshot,
    mergedTombstones,
    remoteTombstones,
    snapshotQueue
  ) {
    if (!this.remote) {
      return false;
    }

    const remoteSessionMap = snapshotRecordMap(remoteSnapshot, "sessions");
    const remoteAnimalMap = snapshotRecordMap(remoteSnapshot, "animals");
    const remoteVisitMap = snapshotRecordMap(remoteSnapshot, "visits");
    const remotePregnancyCheckMap = snapshotRecordMap(remoteSnapshot, "pregnancyChecks");
    const mergedSessionMap = snapshotRecordMap(mergedSnapshot, "sessions");
    const mergedAnimalMap = snapshotRecordMap(mergedSnapshot, "animals");
    const mergedVisitMap = snapshotRecordMap(mergedSnapshot, "visits");
    const mergedPregnancyCheckMap = snapshotRecordMap(mergedSnapshot, "pregnancyChecks");
    const derivedRefresh = createDerivedRefreshTargets();
    const queuedVisitIds = new Set(this.syncMeta.queue
      .filter((entry) => snapshotQueue.has(entry.id) && entry.entityType === "visit" && entry.action === "upsert")
      .map((entry) => entry.entityId));
    const queuedAnimalRestores = new Map(this.syncMeta.queue
      .filter((entry) => snapshotQueue.has(entry.id) && entry.entityType === "animal" && entry.restore)
      .map((entry) => [entry.entityId, entry.restore]));
    let remoteChanged = false;

    const mergedTombstoneKeys = Object.keys(mergedTombstones || {});

    for (let index = 0; index < mergedTombstoneKeys.length; index += 1) {
      const tombstoneKey = mergedTombstoneKeys[index];
      const tombstone = mergedTombstones[tombstoneKey];
      const remoteTombstone = remoteTombstones[tombstoneKey];

      // Publish a scoped animal tombstone only after the remote deletion validates its session.
      if (tombstone.entityType === "animal" && tombstone.sessionId && remoteAnimalMap[tombstone.entityId]) {
        continue;
      }

      if (!remoteTombstone || getTombstoneUpdatedAt(tombstone) > getTombstoneUpdatedAt(remoteTombstone)) {
        await this.remote.upsertSyncTombstone(this.defaultClinicId, tombstone);
        remoteChanged = true;
      }
    }

    const mergedSessions = mergedSnapshot.sessions || [];
    for (let index = 0; index < mergedSessions.length; index += 1) {
      const sessionRecord = mergedSessions[index];
      const remoteSession = remoteSessionMap[sessionRecord.id];

      if (!remoteSession || hasDifferentRecord(remoteSession, sessionRecord)) {
        await this.upsertRemoteSession(sessionRecord);
        remoteChanged = true;
      }
    }

    const mergedAnimals = mergedSnapshot.animals || [];
    for (let index = 0; index < mergedAnimals.length; index += 1) {
      const animalRecord = mergedAnimals[index];
      const remoteAnimal = remoteAnimalMap[animalRecord.id];

      if (!remoteAnimal || hasDifferentRecord(remoteAnimal, animalRecord)) {
        await this.upsertRemoteAnimal(animalRecord, queuedAnimalRestores.get(animalRecord.id));
        remoteChanged = true;
      }
    }

    const mergedVisits = mergedSnapshot.visits || [];
    for (let index = 0; index < mergedVisits.length; index += 1) {
      const visitRecord = mergedVisits[index];
      const remoteVisit = remoteVisitMap[visitRecord.id];
      const isQueued = queuedVisitIds.has(visitRecord.id);
      // A downloaded snapshot is not authoritative about relation deletions.
      const replaceRelations = !remoteVisit || isQueued;
      const hasVisitChange = replaceRelations
        ? !recordsMatchAfterSync(remoteVisit, visitRecord)
        : !recordsMatchAfterSync(getVisitPayloadWithoutRelations(remoteVisit), getVisitPayloadWithoutRelations(visitRecord));

      if (hasVisitChange) {
        const result = await this.upsertRemoteVisit(visitRecord, {
          previousRecord: remoteVisit,
          replaceRelations,
        });

        mergeDerivedRefreshTargets(derivedRefresh, result && result.derivedRefresh);
        remoteChanged = true;
      } else if (isQueued && typeof this.remote.saveVisitRecord === "function") {
        // The primary write may already have succeeded before a previous sync was interrupted.
        addDerivedRefreshForVisit(derivedRefresh, visitRecord, remoteVisit);
      }
    }

    const mergedPregnancyChecks = mergedSnapshot.pregnancyChecks || [];
    for (let index = 0; index < mergedPregnancyChecks.length; index += 1) {
      const pregnancyCheck = mergedPregnancyChecks[index];
      const remotePregnancyCheck = remotePregnancyCheckMap[pregnancyCheck.id];

      if (!remotePregnancyCheck || hasDifferentRecord(remotePregnancyCheck, pregnancyCheck)) {
        await this.upsertRemotePregnancyCheck(pregnancyCheck);
        remoteChanged = true;
      }
    }

    const remoteVisitIds = Object.keys(remoteVisitMap);
    for (let index = 0; index < remoteVisitIds.length; index += 1) {
      const visitId = remoteVisitIds[index];
      const remoteVisit = remoteVisitMap[visitId];
      const tombstone = mergedTombstones[buildEntityKey("visit", visitId)];

      if (!mergedVisitMap[visitId] && tombstone && getTombstoneUpdatedAt(tombstone) >= getRecordUpdatedAt(remoteVisit)) {
        await this.remote.deleteVisit(this.defaultClinicId, remoteVisit.animalId, visitId);
        remoteChanged = true;
      }
    }

    const remoteAnimalIds = Object.keys(remoteAnimalMap);
    for (let index = 0; index < remoteAnimalIds.length; index += 1) {
      const animalId = remoteAnimalIds[index];
      const remoteAnimal = remoteAnimalMap[animalId];
      const tombstone = mergedTombstones[buildEntityKey("animal", animalId)];

      if (!mergedAnimalMap[animalId] && tombstone && getTombstoneUpdatedAt(tombstone) >= getRecordUpdatedAt(remoteAnimal)) {
        await this.deleteRemoteAnimalForTombstone(tombstone);
        const remoteTombstone = remoteTombstones[tombstone.key];
        if (tombstone.sessionId && (!remoteTombstone || getTombstoneUpdatedAt(tombstone) > getTombstoneUpdatedAt(remoteTombstone))) {
          await this.remote.upsertSyncTombstone(this.defaultClinicId, tombstone);
        }
        remoteChanged = true;
      }
    }

    const remoteSessionIds = Object.keys(remoteSessionMap);
    for (let index = 0; index < remoteSessionIds.length; index += 1) {
      const sessionId = remoteSessionIds[index];
      const remoteSession = remoteSessionMap[sessionId];
      const tombstone = mergedTombstones[buildEntityKey("session", sessionId)];

      if (
        sessionId !== app.domain.modelUtils.UNASSIGNED_SESSION_ID &&
        !mergedSessionMap[sessionId] &&
        tombstone &&
        getTombstoneUpdatedAt(tombstone) >= getRecordUpdatedAt(remoteSession)
      ) {
        await this.remote.deleteSessionRecord(this.defaultClinicId, sessionId);
        remoteChanged = true;
      }
    }

    if (hasDerivedRefreshTargets(derivedRefresh)) {
      this.addPendingDerivedRefresh(derivedRefresh);
    }
    if (hasDerivedRefreshTargets(this.syncMeta.pendingDerivedRefresh)) {
      await this.persistState();
      remoteChanged = (await this.flushPendingDerivedRefresh()) || remoteChanged;
    }

    return remoteChanged;
  };

  SyncedEmbryoRepository.prototype.publishClinicSyncMarker = async function () {
    const syncRevision = app.domain.modelUtils.createId("syncrev");
    this.publishingClinicRevisions.add(syncRevision);
    this.emitSyncState();
    try {
      const marker = await this.remote.touchClinicSyncMarker(this.defaultClinicId, {
        deviceId: this.syncMeta.deviceId,
        syncRevision,
      });
      this.lastPublishedClinicRevision = (marker && marker.syncRevision) || syncRevision;
      return marker;
    } finally {
      this.publishingClinicRevisions.delete(syncRevision);
    }
  };

  SyncedEmbryoRepository.prototype.readRemoteSyncState = async function (onProgress, onReadTombstones) {
    let interrupted = false;
    const interruption = new Promise((resolve) => {
      this.interruptRemoteSnapshotRead = () => {
        interrupted = true;
        resolve(null);
      };
    });
    this.emitSyncState();

    try {
      const read = (async () => {
        const snapshot = await buildSnapshotFromRepository(this.remote, this.defaultClinicId, {
          onProgress,
          isInterrupted: () => interrupted,
        });
        if (!snapshot || interrupted) {
          return null;
        }
        if (onReadTombstones) {
          onReadTombstones();
        }
        return { snapshot, tombstones: await this.loadRemoteTombstones() };
      })();
      // A Firestore request already sent may finish later, but its snapshot must not be applied.
      return await Promise.race([read, interruption]);
    } finally {
      this.interruptRemoteSnapshotRead = null;
    }
  };

  SyncedEmbryoRepository.prototype.runSync = async function () {
    const runOptions = resolveRunSyncOptions(arguments[0]);

    if (!this.remote || !this.syncMeta.networkOnline) {
      this.emitSyncState();
      return this.getSyncState();
    }

    if (this.syncPromise) {
      return this.syncPromise;
    }

    if (this.localFlushPromise && (this.flushingAnimalRegistrations || this.hasAnimalRegistrationsToSync(true))) {
      return this.localFlushPromise.then(() => this.runSync(runOptions));
    }

    const shouldSurfaceSync = !runOptions.silent || this.syncMeta.queue.length > 0;

    this.syncMeta.syncing = shouldSurfaceSync;
    this.syncMeta.lastError = null;
    this.manualRevisionCheckError = null;
    this.emitSyncState();

    this.syncPromise = (async () => {
      const syncStartedRemoteRevision = this.syncMeta.lastRemoteRevision;

      try {
        reportBootSyncProgress(runOptions, 46, "Preparazione cache locale...");

        if (this.hasAnimalRegistrationsToSync(true)) {
          // Send the queue before a potentially long clinic-wide refresh.
          await this.flushQueuedLocalChanges({ beforeFullSync: true, reason: runOptions.reason });
        }
        const snapshotQueue = new Set(this.syncMeta.queue.map((entry) => entry.id));
        const draftIds = this.getRegistrationDraftIds();
        const localSnapshot = omitRegistrationDrafts(buildSnapshotFromLocalStore(this.local.store, this.defaultClinicId), draftIds);
        const remoteState = await this.readRemoteSyncState(
          (progress, message) => reportBootSyncProgress(runOptions, progress, message),
          () => reportBootSyncProgress(runOptions, 74, "Lettura modifiche remote...")
        );
        if (!remoteState) {
          return this.getSyncState();
        }
        const { snapshot: remoteSnapshot, tombstones: remoteTombstones } = remoteState;
        let observedRemoteRevision =
          (remoteSnapshot.clinic && remoteSnapshot.clinic.syncRevision) ||
          this.lastObservedRemoteRevision ||
          this.syncMeta.lastRemoteRevision ||
          null;

        reportBootSyncProgress(runOptions, 78, "Unione dati locali e remoti...");

        const merged = mergeSnapshots(
          localSnapshot,
          remoteSnapshot,
          omitRegistrationTombstones(this.syncMeta.tombstones, draftIds),
          remoteTombstones,
          this.defaultClinicId
        );

        const remoteChanged = await this.applyMergedSnapshotToRemote(
          remoteSnapshot, merged.snapshot, merged.tombstones, remoteTombstones, snapshotQueue
        );

        if (remoteChanged && typeof this.remote.touchClinicSyncMarker === "function") {
          reportBootSyncProgress(runOptions, 82, "Aggiornamento archivio remoto...");

          const marker = await this.publishClinicSyncMarker();

          if (marker && marker.syncRevision) {
            this.lastObservedRemoteRevision = marker.syncRevision;
            observedRemoteRevision = marker.syncRevision;
          }
        }

        if (remoteChanged && this.hasAnimalRegistrationsToSync()) {
          await this.flushQueuedLocalChanges({ beforeFullSync: true, reason: runOptions.reason });
        }
        const authoritativeState = remoteChanged
          ? await this.readRemoteSyncState((progress, message) =>
              reportBootSyncProgress(runOptions, Math.max(84, progress), message))
          : remoteState;
        if (!authoritativeState) {
          return this.getSyncState();
        }
        const { snapshot: authoritativeRemoteSnapshot, tombstones: authoritativeRemoteTombstones } = authoritativeState;
        const remainingDraftIds = this.getRegistrationDraftIds();
        const currentLocalSnapshot = omitRegistrationDrafts(buildSnapshotFromLocalStore(this.local.store, this.defaultClinicId), remainingDraftIds);
        const currentLocalTombstones = deepClone(this.syncMeta.tombstones);
        reportBootSyncProgress(runOptions, 88, "Preparazione cache aggiornata...");

        const finalMerged = mergeSnapshots(
          currentLocalSnapshot,
          authoritativeRemoteSnapshot,
          omitRegistrationTombstones(currentLocalTombstones, remainingDraftIds),
          authoritativeRemoteTombstones,
          this.defaultClinicId
        );
        const nextStore = buildStoreFromSnapshot(finalMerged.snapshot, this.defaultClinicId);
        const currentClinic = getClinicNodeFromStore(this.local.store, this.defaultClinicId);
        const nextClinic = getClinicNodeFromStore(nextStore, this.defaultClinicId);
        remainingDraftIds.forEach((animalId) => {
          if (currentClinic && currentClinic.animals[animalId]) {
            nextClinic.animals[animalId] = currentClinic.animals[animalId];
          }
        });
        Object.entries(currentLocalTombstones).forEach(([key, tombstone]) => {
          if (isRegistrationTombstone(tombstone, remainingDraftIds)) {
            finalMerged.tombstones[key] = tombstone;
          }
        });
        const dataChanged =
          hasDifferentRecord(this.local.store, nextStore) || hasDifferentRecord(this.syncMeta.tombstones, finalMerged.tombstones);
        const remainingQueue = this.syncMeta.queue.filter((entry) =>
          !snapshotQueue.has(entry.id) || this.isRegistrationDraftEntry(entry, remainingDraftIds));

        this.local.store = nextStore;
        this.syncMeta.tombstones = finalMerged.tombstones;
        this.syncMeta.queue = remainingQueue;
        this.syncMeta.lastSyncAt = nowIso();
        this.syncMeta.lastError = null;
        if (observedRemoteRevision && (!this.syncMeta.lastRemoteRevision || this.syncMeta.lastRemoteRevision === syncStartedRemoteRevision)) {
          this.syncMeta.lastRemoteRevision = observedRemoteRevision;
        }
        this.lastObservedRemoteRevision = observedRemoteRevision || this.lastObservedRemoteRevision;
        reportBootSyncProgress(runOptions, 90, "Salvataggio cache locale...");
        await this.persistState();
        reportBootSyncProgress(runOptions, 92, "Sincronizzazione iniziale completata...");

        if (dataChanged) {
          this.emitDataChange({
            reason: "sync",
          });
        }

        this.emitSyncState();

        if (remainingQueue.some((entry) => !this.isRegistrationDraftEntry(entry, remainingDraftIds) ||
          (isAnimalRegistration(entry) && !this.syncMeta.registrationConflicts[entry.entityId]))) {
          this.scheduleQueuedLocalChangesFlush({
            reason: "post-sync-retry",
            delayMs: FOREGROUND_SCHEDULE_DELAY_MS,
          });
        }

        return this.getSyncState();
      } catch (error) {
        this.syncMeta.lastError = stringifyError(error);
        await this.persistState();
        this.emitSyncState();
        throw error;
      } finally {
        if (!this.localFlushPromise) {
          this.syncMeta.syncing = false;
        }
        this.syncPromise = null;
        this.emitSyncState();
      }
    })();

    return this.syncPromise;
  };

  SyncedEmbryoRepository.prototype.syncNow = async function ({ checkRevision = false } = {}) {
    await this.ready();
    if (!checkRevision) {
      return this.runSync();
    }
    if (this.manualRevisionCheck || this.syncPromise || this.localFlushPromise) {
      await (this.manualRevisionCheck || this.syncPromise || this.localFlushPromise);
      return this.getSyncState();
    }

    const knownRevision = this.syncMeta.lastRemoteRevision;
    if (!this.remote || !this.syncMeta.networkOnline || !knownRevision || !this.syncMeta.lastSyncAt ||
        this.syncMeta.queue.length || this.registrationNeedsPersistence || this.syncMeta.lastError ||
        this.lastObservedRemoteRevision !== knownRevision || typeof this.remote.getClinicSyncRevision !== "function") {
      await this.runSync();
      return this.getSyncState();
    }

    this.manualRevisionCheckError = null;
    this.manualRevisionCheck = (async () => {
      let timeout;
      let remoteRevision;
      try {
        const revisionRequest = Promise.resolve().then(() => this.remote.getClinicSyncRevision(this.defaultClinicId));
        remoteRevision = await Promise.race([
          revisionRequest,
          new Promise((_, reject) => {
            timeout = setTimeout(() => reject(new Error("Verifica Firestore scaduta. Riprova tra poco.")), MANUAL_REVISION_CHECK_TIMEOUT_MS);
          }),
        ]);
      } catch (error) {
        this.manualRevisionCheckError = stringifyError(error);
        throw error;
      } finally {
        clearTimeout(timeout);
        this.manualRevisionCheck = null;
        if (this.manualRevisionCheckError) {
          this.emitSyncState();
        }
      }
      if (this.syncPromise) {
        await this.syncPromise;
      } else if (remoteRevision !== knownRevision || this.syncMeta.lastRemoteRevision !== knownRevision ||
          this.lastObservedRemoteRevision !== knownRevision || this.syncMeta.queue.length ||
          this.registrationNeedsPersistence || this.syncMeta.lastError) {
        await this.runSync();
      } else if (this.localFlushPromise) {
        await this.localFlushPromise;
      } else if (hasDerivedRefreshTargets(this.syncMeta.pendingDerivedRefresh)) {
        await this.flushQueuedLocalChanges({ reason: "manual" });
      } else {
        this.emitSyncState();
      }
      return this.getSyncState();
    })();
    this.emitSyncState();
    return this.manualRevisionCheck;
  };

  SyncedEmbryoRepository.prototype.getClinic = async function (clinicId) {
    await this.ready();
    return this.local.getClinic(clinicId || this.defaultClinicId);
  };

  SyncedEmbryoRepository.prototype.listSessions = async function (clinicId) {
    await this.ready();
    return this.local.listSessions(clinicId || this.defaultClinicId);
  };

  SyncedEmbryoRepository.prototype.getSession = async function (clinicId, sessionId) {
    await this.ready();
    return this.local.getSession(clinicId || this.defaultClinicId, sessionId);
  };

  SyncedEmbryoRepository.prototype.createSession = async function (payload) {
    await this.ready();

    const sessionPayload = this.markPendingRecord("session", app.domain.helpers.mergeDeep(payload || {}, {
      clinicId: (payload && payload.clinicId) || this.defaultClinicId,
    }));
    const session = await this.local.createSession(sessionPayload);

    this.clearEntityTombstone("session", session.id);
    this.enqueue("upsert", "session", session.id);
    await this.persistState();
    this.scheduleQueuedLocalChangesFlush();
    return session;
  };

  SyncedEmbryoRepository.prototype.updateSession = async function (sessionId, patch, options) {
    await this.ready();

    const nextPatch = this.markPendingRecord("session", patch || {});
    const session = await this.local.updateSession(sessionId, nextPatch, options || { clinicId: this.defaultClinicId });

    this.clearEntityTombstone("session", sessionId);
    this.enqueue("upsert", "session", sessionId);
    await this.persistState();
    this.scheduleQueuedLocalChangesFlush();
    return session;
  };

  SyncedEmbryoRepository.prototype.changeSessionGroups = async function (clinicId, sessionId, change) {
    await this.ready();
    const error = new Error("Prima di modificare i gruppi, attendi il completamento della sincronizzazione.");
    error.code = "session-groups-changed";
    if (!this.remote || clinicId !== this.defaultClinicId || !this.syncMeta.networkOnline ||
        this.syncPromise || this.localFlushPromise || this.hasQueuedLocalWork() || this.changingSessionGroups) {
      throw error;
    }
    this.changingSessionGroups = true;
    try {
      const result = await this.remote.changeSessionGroups(clinicId, sessionId, {...change, deviceId:this.syncMeta.deviceId});
      const clinic = getClinicNodeFromStore(this.local.store, clinicId);
      if (clinic?.sessions?.[sessionId] && !this.hasQueuedLocalWork()) {
        clinic.sessions[sessionId] = result.session;
        for (const updated of result.animals) {
          const node = clinic.animals[updated.id];
          if (node?.record?.sessionId === sessionId) node.record = updated;
        }
        await this.persistState();
        this.emitDataChange({reason:"session-groups"});
      }
      return deepClone(result.session);
    } finally {
      this.changingSessionGroups = false;
    }
  };

  SyncedEmbryoRepository.prototype.deleteSession = async function (clinicId, sessionId, options) {
    await this.ready();

    const resolvedClinicId = clinicId || this.defaultClinicId;
    const clinicNode = getClinicNodeFromStore(this.local.store, resolvedClinicId);
    if (clinicNode && [...this.registeringAnimals].some((id) =>
      clinicNode.animals[id] && getRecordSessionId(clinicNode.animals[id].record) === sessionId)) {
      throw new Error("Registrazione animale in corso. Riprova tra poco.");
    }
    const settings = options || {};
    const tombstones = this.collectSessionDeleteTombstones(resolvedClinicId, sessionId, Boolean(settings.deleteAnimals));
    const result = await this.local.deleteSession(resolvedClinicId, sessionId, settings);

    tombstones.forEach((tombstone) => {
      this.storeTombstone(tombstone);
    });

    this.enqueue("delete", "session", sessionId);
    await this.persistState();
    this.scheduleSync("session-delete", {
      delayMs: FOREGROUND_SCHEDULE_DELAY_MS,
      silent: false,
      force: true,
    });
    return result;
  };

  SyncedEmbryoRepository.prototype.listAnimals = async function (clinicId) {
    await this.ready();
    return this.local.listAnimals(clinicId || this.defaultClinicId);
  };

  SyncedEmbryoRepository.prototype.createAnimal = async function (payload) {
    await this.ready();

    const animalPayload = this.markPendingRecord("animal", app.domain.helpers.mergeDeep(payload || {}, {
      clinicId: (payload && payload.clinicId) || this.defaultClinicId,
    }));
    this.assertAnimalNotRegistering(animalPayload.id);
    if (animalPayload.id && this.resolveAnimalId(animalPayload.clinicId, animalPayload.id) !== animalPayload.id) {
      throw repositories.animalIdentityConflict(animalPayload, "anagrafica gia associata a un altro identificativo");
    }
    const clinicNode = getClinicNodeFromStore(this.local.store, animalPayload.clinicId);
    const registration = !animalPayload.id || !clinicNode || !clinicNode.animals[animalPayload.id];
    const animal = await this.local.createAnimal(animalPayload);

    this.clearEntityTombstone("animal", animal.id);
    this.enqueue("upsert", "animal", animal.id, { registration });
    await this.persistState();
    this.scheduleQueuedLocalChangesFlush();
    return animal;
  };

  SyncedEmbryoRepository.prototype.restoreAnimalRecord = async function (payload, peerIds) {
    await this.ready();
    this.assertAnimalNotRegistering(payload.id);
    if (this.resolveAnimalId(payload.clinicId, payload.id) !== payload.id) {
      throw repositories.animalIdentityConflict(payload, "identificativo del backup gia associato a un altro animale");
    }

    const animal = await this.local.restoreAnimalRecord(this.markPendingRecord("animal", payload), peerIds);
    this.clearEntityTombstone("animal", animal.id);
    this.enqueue("upsert", "animal", animal.id, {
      restore: { slot: repositories.animalSessionCodeKey(animal), peerIds },
    });
    await this.persistState({ required: true });
    this.scheduleQueuedLocalChangesFlush();
    return animal;
  };

  SyncedEmbryoRepository.prototype.updateAnimal = async function (animalId, patch, options) {
    await this.ready();
    this.assertAnimalNotRegistering(animalId);

    const nextPatch = this.markPendingRecord("animal", patch || {});
    const animal = await this.local.updateAnimal(animalId, nextPatch, options || { clinicId: this.defaultClinicId });

    this.clearEntityTombstone("animal", animalId);
    this.enqueue("upsert", "animal", animalId);
    await this.persistState();
    this.scheduleQueuedLocalChangesFlush();
    return animal;
  };

  SyncedEmbryoRepository.prototype.assignAnimalSession = async function (clinicId, animalId, sessionId) {
    await this.ready();

    const resolvedClinicId = clinicId || this.defaultClinicId;
    const session = await this.local.getSession(resolvedClinicId, sessionId);
    this.assertAnimalNotRegistering(animalId);
    const animal = await this.local.updateAnimal(
      animalId,
      this.markPendingRecord("animal", {
        sessionId: session.id,
        sessionName: session.name,
        updatedBy: "demo_user",
      }),
      { clinicId: resolvedClinicId }
    );

    this.clearEntityTombstone("animal", animalId);
    this.enqueue("upsert", "animal", animalId);
    await this.persistState();
    this.scheduleQueuedLocalChangesFlush();
    return animal;
  };

  SyncedEmbryoRepository.prototype.deleteAnimal = async function (clinicId, animalId, options) {
    await this.ready();

    const resolvedClinicId = clinicId || this.defaultClinicId;
    const animal = await this.local.getAnimal(resolvedClinicId, animalId);
    this.assertAnimalNotRegistering(animalId);
    if (this.getAnimalRegistrationConflict(animalId)) {
      throw new Error("Risolvi prima il conflitto dell'anagrafica, per non eliminare dati dell'altro animale.");
    }
    const tombstone = createTombstone("animal", animalId, {
      clinicId: resolvedClinicId,
      sessionId: options && options.sessionId,
      updatedBy: animal.updatedBy || "demo_user",
      deviceId: this.syncMeta.deviceId,
    });

    await this.local.deleteAnimal(resolvedClinicId, animalId, options);
    this.storeTombstone(tombstone);
    this.enqueue("delete", "animal", animalId);
    await this.persistState();
    this.scheduleQueuedLocalChangesFlush();
    return true;
  };

  SyncedEmbryoRepository.prototype.getAnimal = async function (clinicId, animalId) {
    await this.ready();
    return this.local.getAnimal(clinicId || this.defaultClinicId, this.resolveAnimalId(clinicId, animalId));
  };

  SyncedEmbryoRepository.prototype.listAnimalVisits = async function (clinicId, animalId) {
    await this.ready();
    return this.local.listAnimalVisits(clinicId || this.defaultClinicId, this.resolveAnimalId(clinicId, animalId));
  };

  SyncedEmbryoRepository.prototype.getVisit = async function (clinicId, animalId, visitId) {
    await this.ready();
    return this.local.getVisit(clinicId || this.defaultClinicId, this.resolveAnimalId(clinicId, animalId), visitId);
  };

  SyncedEmbryoRepository.prototype.saveVisit = async function (clinicId, animalId, visitPayload) {
    await this.ready();
    animalId = this.resolveAnimalId(clinicId, animalId);

    const payload = this.markPendingRecord("visit", app.domain.helpers.mergeDeep(visitPayload || {}, {
      clinicId: clinicId || this.defaultClinicId,
      animalId,
    }));
    const visit = await this.local.saveVisit(clinicId || this.defaultClinicId, animalId, payload);

    this.clearEntityTombstone("visit", visit.id);
    this.enqueue("upsert", "visit", visit.id);
    await this.persistState({ required: true });
    this.scheduleQueuedLocalChangesFlush();
    return visit;
  };

  SyncedEmbryoRepository.prototype.deleteVisit = async function (clinicId, animalId, visitId) {
    await this.ready();
    animalId = this.resolveAnimalId(clinicId, animalId);

    const resolvedClinicId = clinicId || this.defaultClinicId;
    const visit = await this.local.getVisit(resolvedClinicId, animalId, visitId);
    const tombstone = createTombstone("visit", visitId, {
      clinicId: resolvedClinicId,
      animalId,
      visitId,
      updatedBy: visit.updatedBy || "demo_user",
      deviceId: this.syncMeta.deviceId,
    });

    await this.local.deleteVisit(resolvedClinicId, animalId, visitId);
    this.storeTombstone(tombstone);
    this.enqueue("delete", "visit", visitId);
    await this.persistState();
    this.scheduleQueuedLocalChangesFlush();
    return true;
  };

  SyncedEmbryoRepository.prototype.listPregnancyChecks = async function (clinicId, animalId) {
    await this.ready();
    return this.local.listPregnancyChecks(clinicId || this.defaultClinicId, this.resolveAnimalId(clinicId, animalId));
  };

  SyncedEmbryoRepository.prototype.savePregnancyCheck = async function (clinicId, animalId, payload) {
    await this.ready();
    animalId = this.resolveAnimalId(clinicId, animalId);

    const checkPayload = this.markPendingRecord("pregnancyCheck", app.domain.helpers.mergeDeep(payload || {}, {
      clinicId: clinicId || this.defaultClinicId,
      animalId,
    }));
    const check = await this.local.savePregnancyCheck(clinicId || this.defaultClinicId, animalId, checkPayload);

    this.clearEntityTombstone("pregnancyCheck", check.id);
    this.enqueue("upsert", "pregnancyCheck", check.id);
    await this.persistState({ required: true });
    this.scheduleQueuedLocalChangesFlush();
    return check;
  };

  SyncedEmbryoRepository.prototype.saveVisitAttachment = async function (clinicId, animalId, visitId, payload) {
    await this.ready();
    animalId = this.resolveAnimalId(clinicId, animalId);

    const attachmentPayload = this.markPendingRecord("attachment", app.domain.helpers.mergeDeep(payload || {}, {
      clinicId: clinicId || this.defaultClinicId,
      animalId,
      visitId,
    }));
    const attachment = await this.local.saveVisitAttachment(clinicId || this.defaultClinicId, animalId, visitId, attachmentPayload);

    await this.touchLocalVisit(clinicId || this.defaultClinicId, animalId, visitId);
    await this.persistState({ required: true });
    this.scheduleQueuedLocalChangesFlush();
    return attachment;
  };

  SyncedEmbryoRepository.prototype.replaceVisitAttachments = async function (clinicId, animalId, visitId, payloads) {
    await this.ready();
    animalId = this.resolveAnimalId(clinicId, animalId);

    const resolvedClinicId = clinicId || this.defaultClinicId;
    const nextPayloads = (payloads || []).map((payload) => {
      return this.markPendingRecord("attachment", app.domain.helpers.mergeDeep(payload || {}, {
        clinicId: resolvedClinicId,
        animalId,
        visitId,
      }));
    });
    const attachments = await this.local.replaceVisitAttachments(resolvedClinicId, animalId, visitId, nextPayloads);

    await this.touchLocalVisit(resolvedClinicId, animalId, visitId);
    await this.persistState({ required: true });
    this.scheduleQueuedLocalChangesFlush();
    return attachments;
  };

  SyncedEmbryoRepository.prototype.saveProtocolEvent = async function (clinicId, animalId, visitId, payload) {
    await this.ready();
    animalId = this.resolveAnimalId(clinicId, animalId);

    const resolvedClinicId = clinicId || this.defaultClinicId;
    const eventPayload = this.markPendingRecord("event", app.domain.helpers.mergeDeep(payload || {}, {
      clinicId: resolvedClinicId,
      animalId,
      visitId,
    }));
    const eventRecord = await this.local.saveProtocolEvent(resolvedClinicId, animalId, visitId, eventPayload);

    await this.touchLocalVisit(resolvedClinicId, animalId, visitId);
    await this.persistState({ required: true });
    this.scheduleQueuedLocalChangesFlush();
    return eventRecord;
  };

  SyncedEmbryoRepository.prototype.replaceProtocolEvents = async function (clinicId, animalId, visitId, payloads) {
    await this.ready();
    animalId = this.resolveAnimalId(clinicId, animalId);

    const resolvedClinicId = clinicId || this.defaultClinicId;
    const nextPayloads = (payloads || []).map((payload) => {
      return this.markPendingRecord("event", app.domain.helpers.mergeDeep(payload || {}, {
        clinicId: resolvedClinicId,
        animalId,
        visitId,
      }));
    });
    const events = await this.local.replaceProtocolEvents(resolvedClinicId, animalId, visitId, nextPayloads);

    await this.touchLocalVisit(resolvedClinicId, animalId, visitId);
    await this.persistState({ required: true });
    this.scheduleQueuedLocalChangesFlush();
    return events;
  };

  SyncedEmbryoRepository.prototype.recomputeAllSessionDateRanges = async function () {
    await this.ready();
    return null;
  };

  SyncedEmbryoRepository.prototype.mergeImportedSyncTombstones = async function (clinicId, tombstones) {
    await this.ready();

    const resolvedClinicId = clinicId || this.defaultClinicId;
    const nextTombstones = Array.isArray(tombstones) ? tombstones : [];

    nextTombstones.forEach((tombstone) => {
      if (!tombstone || !tombstone.key) {
        return;
      }

      const nextTombstone = deepClone(tombstone);
      nextTombstone.clinicId = resolvedClinicId;

      const currentTombstone = this.syncMeta.tombstones[nextTombstone.key];

      if (!currentTombstone || getTombstoneUpdatedAt(nextTombstone) >= getTombstoneUpdatedAt(currentTombstone)) {
        this.syncMeta.tombstones[nextTombstone.key] = nextTombstone;
      }
    });

    await this.persistState();
    this.emitSyncState();
    this.scheduleSync();
    return Object.keys(this.syncMeta.tombstones).length;
  };

  repositories.SyncedEmbryoRepository = SyncedEmbryoRepository;
})();
