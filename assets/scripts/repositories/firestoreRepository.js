(function () {
  const app = (window.EmbryoApp = window.EmbryoApp || {});
  const repositories = (app.repositories = app.repositories || {});
  const VISIT_READ_BATCH_SIZE = 12;

  function sortByDateDesc(items, fieldName) {
    return items.sort((left, right) => {
      return new Date(right[fieldName]).getTime() - new Date(left[fieldName]).getTime();
    });
  }

  function clone(value) {
    return app.domain.helpers.deepClone(value);
  }

  function cloneTombstone(value) {
    return JSON.parse(JSON.stringify(value || null));
  }

  function createClinicSyncMarker(deviceId) {
    const updatedAt = app.domain.modelUtils.nowIso();

    return {
      syncRevision: app.domain.modelUtils.createId("syncrev"),
      syncUpdatedAt: updatedAt,
      syncDeviceId: deviceId || "",
    };
  }

  function getRecordSessionId(record) {
    return (record && record.sessionId) || app.domain.modelUtils.UNASSIGNED_SESSION_ID;
  }

  function groupList(session) {
    return Array.isArray(session.groups) ? session.groups.map((group) => ({id:group?.id, name:group?.name})) : [];
  }

  function groupConflict() {
    const error = new Error("Gruppi o anagrafiche cambiati sul server. Sincronizza e riprova.");
    error.code = "session-groups-changed";
    return error;
  }

  function keepValidGroup(animal, session, previous) {
    if (session && Array.isArray(session.groups) && animal.groupId && !session.groups.some(({id}) => id === animal.groupId)) {
      animal.groupId = previous?.sessionId === animal.sessionId && session.groups.some(({id}) => id === previous.groupId)
        ? previous.groupId : "";
      animal.groupName = "";
    }
  }

  function getVisitTimestamp(visit) {
    const timestamp = visit && visit.visitAt ? new Date(visit.visitAt).getTime() : NaN;
    return Number.isFinite(timestamp) ? timestamp : null;
  }

  function getLatestBodyConditionScore(visits, fallbackValue) {
    for (let index = 0; index < (visits || []).length; index += 1) {
      const visit = visits[index];

      if (visit && visit.bodyConditionScore !== null && visit.bodyConditionScore !== undefined) {
        return visit.bodyConditionScore;
      }
    }

    return fallbackValue === undefined ? null : fallbackValue;
  }

  function createUnassignedSessionRecord(clinicId) {
    return app.domain.normalizers.session(
      app.domain.helpers.mergeDeep(app.domain.models.createUnassignedSessionTemplate(), {
        clinicId,
      })
    );
  }

  function hasFirebaseConfig(config) {
    return Boolean(config && config.apiKey && config.projectId && config.appId);
  }

  function getFirebaseGlobal() {
    if (app.platform && app.platform.providers && typeof app.platform.providers.getFirebase === "function") {
      return app.platform.providers.getFirebase();
    }

    return window.firebase || null;
  }

  function createFirebaseApp(firebaseGlobal, config) {
    if (firebaseGlobal.apps && firebaseGlobal.apps.length > 0) {
      return firebaseGlobal.apps[0];
    }

    return firebaseGlobal.initializeApp(config);
  }

  async function deleteCollection(collectionRef) {
    const snapshot = await collectionRef.get();

    for (let index = 0; index < snapshot.docs.length; index += 1) {
      await snapshot.docs[index].ref.delete();
    }
  }

  function normalizeVisitRecord(clinicId, animalId, payload) {
    return app.domain.normalizers.visit(app.domain.helpers.mergeDeep(payload || {}, { clinicId, animalId }));
  }

  function addVisitRelationWrites(batch, collection, payloads, previous, normalize) {
    const oldRecords = new Map((previous || []).map((record) => [record.id, record]));
    for (const payload of payloads || []) {
      const record = normalize({ ...payload, syncStatus: "synced" });
      const old = oldRecords.get(record.id);
      if (!old || JSON.stringify(record) !== JSON.stringify({ ...old, syncStatus: "synced" })) {
        batch.set(collection.doc(record.id), record);
      }
      oldRecords.delete(record.id);
    }

    // Only remove relations seen in the previous revision, not newly arrived documents.
    oldRecords.forEach((record, id) => batch.delete(collection.doc(id)));
  }

  function FirestoreEmbryoRepository(options) {
    const settings = options || {};
    const firebaseGlobal = getFirebaseGlobal();

    if (!firebaseGlobal || typeof firebaseGlobal.initializeApp !== "function") {
      throw new Error("Firebase SDK non disponibile nella pagina.");
    }

    if (!hasFirebaseConfig(settings.config)) {
      throw new Error("Configurazione Firebase incompleta.");
    }

    createFirebaseApp(firebaseGlobal, settings.config);

    this.name = "firestore";
    this.defaultClinicId = settings.defaultClinicId || "clinic_main";
    this.firebase = firebaseGlobal;
    this.db = firebaseGlobal.firestore();
    this.readyPromise = Promise.resolve();

    if (settings.enableOffline !== false && typeof this.db.enablePersistence === "function") {
      this.readyPromise = this.db
        .enablePersistence({ synchronizeTabs: true })
        .catch(() => Promise.resolve());
    }
  }

  FirestoreEmbryoRepository.prototype.ready = async function () {
    await this.readyPromise;
  };

  FirestoreEmbryoRepository.prototype.clinicRef = function (clinicId) {
    return this.db.collection("clinics").doc(clinicId || this.defaultClinicId);
  };

  FirestoreEmbryoRepository.prototype.animalsCollection = function (clinicId) {
    return this.clinicRef(clinicId).collection("animals");
  };

  FirestoreEmbryoRepository.prototype.sessionsCollection = function (clinicId) {
    return this.clinicRef(clinicId).collection("sessions");
  };

  FirestoreEmbryoRepository.prototype.sessionRef = function (clinicId, sessionId) {
    return this.sessionsCollection(clinicId).doc(sessionId);
  };

  FirestoreEmbryoRepository.prototype.animalRef = function (clinicId, animalId) {
    return this.animalsCollection(clinicId).doc(animalId);
  };

  FirestoreEmbryoRepository.prototype.visitsCollection = function (clinicId, animalId) {
    return this.animalRef(clinicId, animalId).collection("visits");
  };

  FirestoreEmbryoRepository.prototype.visitRef = function (clinicId, animalId, visitId) {
    return this.visitsCollection(clinicId, animalId).doc(visitId);
  };

  FirestoreEmbryoRepository.prototype.attachmentsCollection = function (clinicId, animalId, visitId) {
    return this.visitRef(clinicId, animalId, visitId).collection("attachments");
  };

  FirestoreEmbryoRepository.prototype.eventsCollection = function (clinicId, animalId, visitId) {
    return this.visitRef(clinicId, animalId, visitId).collection("events");
  };

  FirestoreEmbryoRepository.prototype.pregnancyChecksCollection = function (clinicId, animalId) {
    return this.animalRef(clinicId, animalId).collection("pregnancyChecks");
  };

  FirestoreEmbryoRepository.prototype.syncTombstonesCollection = function (clinicId) {
    return this.clinicRef(clinicId).collection("syncTombstones");
  };

  FirestoreEmbryoRepository.prototype.touchClinicSyncMarker = async function (clinicId, payload) {
    const resolvedClinicId = clinicId || this.defaultClinicId;
    const marker = app.domain.helpers.mergeDeep(createClinicSyncMarker(payload && payload.deviceId), payload || {});

    await this.ready();
    await this.clinicRef(resolvedClinicId).set(marker, { merge: true });
    return clone(marker);
  };

  FirestoreEmbryoRepository.prototype.getClinicSyncRevision = async function (clinicId) {
    await this.ready();
    const snapshot = await this.clinicRef(clinicId).get({ source: "server" });
    const revision = snapshot.exists && !snapshot.metadata.hasPendingWrites ? snapshot.data().syncRevision : null;
    return typeof revision === "string" && revision ? revision : null;
  };

  FirestoreEmbryoRepository.prototype.subscribeClinicSyncMarker = function (clinicId, listener) {
    const resolvedClinicId = clinicId || this.defaultClinicId;

    if (typeof listener !== "function") {
      return function () {};
    }

    let isInitialDelivery = true;

    return this.clinicRef(resolvedClinicId).onSnapshot(
      (snapshot) => {
        const data = snapshot && snapshot.exists ? snapshot.data() : {};

        listener({
          clinicId: resolvedClinicId,
          revision: (data && data.syncRevision) || null,
          updatedAt: (data && data.syncUpdatedAt) || null,
          deviceId: (data && data.syncDeviceId) || "",
          initial: isInitialDelivery,
        });

        if (isInitialDelivery) {
          isInitialDelivery = false;
        }
      },
      (error) => {
        console.warn("Clinic sync marker subscription failed.", error);
      }
    );
  };

  FirestoreEmbryoRepository.prototype.buildVisitWithRelations = async function (clinicId, animalId, visitDoc) {
    const visitRecord = app.domain.normalizers.visit(visitDoc.data());
    const [attachmentsSnap, eventsSnap] = await Promise.all([
      this.attachmentsCollection(clinicId, animalId, visitRecord.id).get(),
      this.eventsCollection(clinicId, animalId, visitRecord.id).get(),
    ]);

    visitRecord.attachments = attachmentsSnap.docs.map((doc) => app.domain.normalizers.attachment(doc.data()));
    visitRecord.events = sortByDateDesc(
      eventsSnap.docs.map((doc) => app.domain.normalizers.protocolEvent(doc.data())),
      "eventAt"
    );

    return visitRecord;
  };

  FirestoreEmbryoRepository.prototype.ensureUnassignedSession = async function (clinicId) {
    const resolvedClinicId = clinicId || this.defaultClinicId;
    const session = createUnassignedSessionRecord(resolvedClinicId);
    const ref = this.sessionRef(resolvedClinicId, session.id);
    const snapshot = await ref.get();

    if (!snapshot.exists) {
      await ref.set(session);
      return session;
    }

    return app.domain.normalizers.session(snapshot.data());
  };

  FirestoreEmbryoRepository.prototype.updateAnimalVisitsSession = async function (clinicId, animalId, session) {
    const snapshot = await this.visitsCollection(clinicId, animalId).get();

    for (let index = 0; index < snapshot.docs.length; index += 1) {
      const doc = snapshot.docs[index];
      const normalizedVisit = app.domain.normalizers.visit(
        app.domain.helpers.mergeDeep(doc.data(), {
          sessionId: session.id,
          sessionName: session.name,
          updatedAt: app.domain.modelUtils.nowIso(),
        })
      );

      await doc.ref.set(normalizedVisit);
    }
  };

  FirestoreEmbryoRepository.prototype.updateSessionReferences = async function (clinicId, session) {
    const snapshot = await this.animalsCollection(clinicId).get();

    for (let index = 0; index < snapshot.docs.length; index += 1) {
      const doc = snapshot.docs[index];
      const animal = app.domain.normalizers.animal(doc.data());

      if (animal.sessionId !== session.id) {
        continue;
      }

      const nextAnimal = app.domain.normalizers.animal(
        app.domain.helpers.mergeDeep(animal, {
          sessionName: session.name,
          updatedAt: app.domain.modelUtils.nowIso(),
        })
      );

      await doc.ref.set(nextAnimal);
      await this.updateAnimalVisitsSession(clinicId, animal.id, session);
    }
  };

  FirestoreEmbryoRepository.prototype.recomputeAnimalRollup = async function (clinicId, animalId) {
    const animalSnapshot = await this.animalRef(clinicId, animalId).get();

    if (!animalSnapshot.exists) {
      return;
    }

    const animalRecord = app.domain.normalizers.animal(animalSnapshot.data());
    const visitsSnapshot = await this.visitsCollection(clinicId, animalId).get();
    const visits = sortByDateDesc(
      visitsSnapshot.docs.map((doc) => app.domain.normalizers.visit(doc.data())),
      "visitAt"
    );
    const latestVisit = visits[0] || null;
    const mergedAnimal = app.domain.helpers.mergeDeep(animalRecord, {
      visitCount: visits.length,
      lastVisitAt: latestVisit ? latestVisit.visitAt : null,
      lastVisitId: latestVisit ? latestVisit.id : null,
      lastVisitSummary: latestVisit ? app.domain.normalizers.animalSnapshotFromVisit(latestVisit) : null,
      bodyConditionScore: getLatestBodyConditionScore(visits, visits.length ? null : animalRecord.bodyConditionScore),
      updatedAt: app.domain.modelUtils.nowIso(),
    });

    await this.animalRef(clinicId, animalId).set(app.domain.normalizers.animal(mergedAnimal));
  };

  FirestoreEmbryoRepository.prototype.recomputeSessionDateRange = async function (clinicId, sessionId) {
    const resolvedSessionId = sessionId || app.domain.modelUtils.UNASSIGNED_SESSION_ID;
    const [session] = await this.recomputeSessionsDateRange(clinicId, [resolvedSessionId]);
    return session || null;
  };

  FirestoreEmbryoRepository.prototype.recomputeSessionsDateRange = async function (clinicId, sessionIds) {
    const resolvedClinicId = clinicId || this.defaultClinicId;
    const uniqueSessionIds = Array.from(new Set((sessionIds || []).filter(Boolean)));

    if (!uniqueSessionIds.length) {
      return [];
    }

    await this.ready();
    const sessions = await Promise.all(uniqueSessionIds.map(async (sessionId) => {
      if (sessionId === app.domain.modelUtils.UNASSIGNED_SESSION_ID) {
        return this.ensureUnassignedSession(resolvedClinicId);
      }
      const snapshot = await this.sessionRef(resolvedClinicId, sessionId).get();
      return snapshot.exists ? app.domain.normalizers.session({ ...snapshot.data(), id: sessionId }) : null;
    }));
    const ranges = new Map(sessions.filter(Boolean).map((session) => [session.id, { start: null, end: null }]));

    if (!ranges.size) {
      return [];
    }

    // Visit history can belong to a different session from the animal's current one.
    const animalSnapshot = await this.animalsCollection(resolvedClinicId).get();
    for (let index = 0; index < animalSnapshot.docs.length; index += VISIT_READ_BATCH_SIZE) {
      const snapshots = await Promise.all(animalSnapshot.docs.slice(index, index + VISIT_READ_BATCH_SIZE)
        .map((doc) => this.visitsCollection(resolvedClinicId, doc.id).get()));

      snapshots.forEach((snapshot) => {
        snapshot.docs.forEach((visitDoc) => {
          const visit = app.domain.normalizers.visit(visitDoc.data());
          const range = ranges.get(getRecordSessionId(visit));
          const timestamp = getVisitTimestamp(visit);

          if (range && timestamp !== null) {
            range.start = range.start === null ? timestamp : Math.min(range.start, timestamp);
            range.end = range.end === null ? timestamp : Math.max(range.end, timestamp);
          }
        });
      });
    }

    const results = [];
    for (const session of sessions.filter(Boolean)) {
      const range = ranges.get(session.id);
      const startDate = range.start === null ? null : new Date(range.start).toISOString();
      const endDate = range.end === null ? null : new Date(range.end).toISOString();
      if ((session.startDate || null) === startDate && (session.endDate || null) === endDate) {
        results.push(session);
        continue;
      }
      const patch = { startDate, endDate, updatedAt: app.domain.modelUtils.nowIso() };
      await this.sessionRef(resolvedClinicId, session.id).update(patch);
      results.push({ ...session, ...patch });
    }
    return results;
  };

  FirestoreEmbryoRepository.prototype.recomputeAllSessionDateRanges = async function (clinicId) {
    const resolvedClinicId = clinicId || this.defaultClinicId;

    await this.ready();
    await this.ensureUnassignedSession(resolvedClinicId);

    const snapshot = await this.sessionsCollection(resolvedClinicId).get();
    await this.recomputeSessionsDateRange(
      resolvedClinicId,
      snapshot.docs.map((doc) => doc.id)
    );
  };

  FirestoreEmbryoRepository.prototype.getClinic = async function (clinicId) {
    const resolvedClinicId = clinicId || this.defaultClinicId;
    const ref = this.clinicRef(resolvedClinicId);

    await this.ready();

    const snapshot = await ref.get();

    if (!snapshot.exists) {
      const clinic = app.domain.normalizers.clinic({
        id: resolvedClinicId,
        name: "Embryo Sardegna",
      });

      await ref.set(clinic);
      return clinic;
    }

    return app.domain.normalizers.clinic(snapshot.data());
  };

  FirestoreEmbryoRepository.prototype.listSessions = async function (clinicId) {
    const resolvedClinicId = clinicId || this.defaultClinicId;
    const fallbackSession = createUnassignedSessionRecord(resolvedClinicId);

    await this.ready();
    await this.getClinic(resolvedClinicId);

    try {
      await this.ensureUnassignedSession(resolvedClinicId);
    } catch (error) {
      console.warn("Unassigned session could not be persisted; using virtual fallback.", error);
    }

    let sessions = [];

    try {
      const snapshot = await this.sessionsCollection(resolvedClinicId).get();
      sessions = snapshot.docs.map((doc) => app.domain.normalizers.session(doc.data()));
    } catch (error) {
      console.warn("Sessions collection unavailable; using virtual fallback.", error);
      sessions = [];
    }

    if (!sessions.some((session) => session.id === fallbackSession.id)) {
      sessions.unshift(fallbackSession);
    }

    return sessions.sort((left, right) => {
      if (left.id === app.domain.modelUtils.UNASSIGNED_SESSION_ID) {
        return -1;
      }

      if (right.id === app.domain.modelUtils.UNASSIGNED_SESSION_ID) {
        return 1;
      }

      return left.name.localeCompare(right.name, "it");
    });
  };

  FirestoreEmbryoRepository.prototype.getSession = async function (clinicId, sessionId) {
    const resolvedClinicId = clinicId || this.defaultClinicId;
    const resolvedSessionId = sessionId || app.domain.modelUtils.UNASSIGNED_SESSION_ID;

    await this.ready();

    if (resolvedSessionId === app.domain.modelUtils.UNASSIGNED_SESSION_ID) {
      try {
        return await this.ensureUnassignedSession(resolvedClinicId);
      } catch (error) {
        console.warn("Unassigned session could not be loaded; using virtual fallback.", error);
        return createUnassignedSessionRecord(resolvedClinicId);
      }
    }

    const snapshot = await this.sessionRef(resolvedClinicId, resolvedSessionId).get();

    if (!snapshot.exists) {
      throw new Error(`Session not found: ${resolvedSessionId}`);
    }

    return app.domain.normalizers.session(snapshot.data());
  };

  FirestoreEmbryoRepository.prototype.createSession = async function (payload) {
    const normalizedSession = app.domain.normalizers.session(payload);

    await this.ready();
    await this.getClinic(normalizedSession.clinicId);
    await this.ensureUnassignedSession(normalizedSession.clinicId);
    await this.sessionRef(normalizedSession.clinicId, normalizedSession.id).set(normalizedSession);

    return this.getSession(normalizedSession.clinicId, normalizedSession.id);
  };

  FirestoreEmbryoRepository.prototype.updateSession = async function (sessionId, patch, options) {
    const settings = options || {};
    const clinicId = settings.clinicId || this.defaultClinicId;
    const existingSession = await this.getSession(clinicId, sessionId);
    const mergedSession = app.domain.helpers.mergeDeep(existingSession, patch || {});
    const normalizedSession = app.domain.normalizers.session(mergedSession);

    await this.sessionRef(clinicId, sessionId).set(normalizedSession);

    if (existingSession.name !== normalizedSession.name) {
      await this.updateSessionReferences(clinicId, normalizedSession);
    }

    return this.getSession(clinicId, sessionId);
  };

  FirestoreEmbryoRepository.prototype.changeSessionGroups = async function (clinicId, sessionId, change) {
    const {groups, expectedGroups, expectedSessionName, assignments = [], requireAllAnimals = false, deviceId} = change;
    if (!sessionId || sessionId === app.domain.modelUtils.UNASSIGNED_SESSION_ID ||
        !Array.isArray(groups) || !Array.isArray(expectedGroups) || !Array.isArray(assignments) ||
        groups.length > 50 || assignments.length > 450 || (requireAllAnimals && !expectedSessionName)) {
      throw groupConflict();
    }
    const nextGroups = groupList({groups});
    const ids = new Set(nextGroups.map(({id}) => id));
    const names = new Set(nextGroups.map(({name}) => typeof name === "string" && name.trim().toLowerCase()));
    const byId = new Map(assignments.map((entry) => [entry.id, entry]));
    if (ids.size !== nextGroups.length || names.size !== nextGroups.length || byId.size !== assignments.length ||
        nextGroups.some(({id, name}) => typeof id !== "string" || !id.trim() || typeof name !== "string" || !name.trim() || name.length > 80) ||
        assignments.some(({id, groupId}) => typeof id !== "string" || !id || typeof groupId !== "string" || (groupId && !ids.has(groupId)))) {
      throw groupConflict();
    }
    await this.ready();
    const sessionRef = this.sessionRef(clinicId, sessionId);
    const revision = this.animalIdentityRevisionRef(clinicId, sessionId);
    return this.db.runTransaction(async (tx) => {
      const sessionDoc = await tx.get(sessionRef);
      await tx.get(revision);
      if (!sessionDoc.exists || JSON.stringify(groupList(sessionDoc.data())) !== JSON.stringify(groupList({groups:expectedGroups}))) {
        throw groupConflict();
      }
      const session = sessionDoc.data();
      if (expectedSessionName && session.name !== expectedSessionName) throw groupConflict();
      const removed = new Set(groupList(session).filter(({id}) => !ids.has(id)).map(({id}) => id));
      if (removed.size || requireAllAnimals) {
        const members = await this.listAnimalsInSessionFromServer(clinicId, sessionId);
        const required = requireAllAnimals ? members : members.filter(({groupId}) => removed.has(groupId));
        if (required.some(({id}) => !byId.has(id)) || (requireAllAnimals && required.length !== byId.size)) throw groupConflict();
      }
      const records = await Promise.all(assignments.map(async (assignment) => {
        const ref = this.animalRef(clinicId, assignment.id);
        const snap = await tx.get(ref);
        const animal = snap.exists ? snap.data() : null;
        if (!animal || animal.deletedAt || animal.sessionId !== sessionId ||
            String(animal.animalCode) !== String(assignment.animalCode) ||
            (animal.groupId || "") !== (assignment.expectedGroupId || "")) {
          throw groupConflict();
        }
        return {ref, animal, assignment};
      }));
      const marker = createClinicSyncMarker(deviceId);
      const stamp = (record) => new Date(Math.max(Date.parse(marker.syncUpdatedAt), (Date.parse(record.updatedAt) || 0) + 1)).toISOString();
      const patch = {groups:nextGroups, updatedAt:stamp(session)};
      const animals = records.map(({ref, animal, assignment}) => {
        const fields = {groupId:assignment.groupId, groupName:"", updatedAt:stamp(animal)};
        tx.update(ref, fields);
        return app.domain.normalizers.animal({...animal, ...fields, id:assignment.id});
      });
      tx.update(sessionRef, patch);
      tx.set(revision, {revision:app.domain.modelUtils.createId("identity")}, {merge:true});
      tx.set(this.clinicRef(clinicId), marker, {merge:true});
      return {session:app.domain.normalizers.session({...session, ...patch}), animals};
    });
  };

  FirestoreEmbryoRepository.prototype.deleteSession = async function (clinicId, sessionId, options) {
    const settings = options || {};
    const resolvedClinicId = clinicId || this.defaultClinicId;
    const resolvedSessionId = sessionId || app.domain.modelUtils.UNASSIGNED_SESSION_ID;

    if (resolvedSessionId === app.domain.modelUtils.UNASSIGNED_SESSION_ID) {
      throw new Error("Cannot delete the unassigned session");
    }

    await this.ready();
    await this.getSession(resolvedClinicId, resolvedSessionId);

    const unassignedSession = await this.ensureUnassignedSession(resolvedClinicId);
    const animals = await this.listAnimals(resolvedClinicId);
    const result = {
      sessionId: resolvedSessionId,
      deletedAnimals: 0,
      deletedVisits: 0,
      reassignedAnimals: 0,
    };

    for (let index = 0; index < animals.length; index += 1) {
      const animal = animals[index];
      const animalBelongsToSession = getRecordSessionId(animal) === resolvedSessionId;
      const visits = await this.listAnimalVisits(resolvedClinicId, animal.id);

      if (settings.deleteAnimals && animalBelongsToSession) {
        result.deletedVisits += visits.length;
        await this.deleteAnimal(resolvedClinicId, animal.id);
        result.deletedAnimals += 1;
        continue;
      }

      let animalChanged = false;

      for (let visitIndex = 0; visitIndex < visits.length; visitIndex += 1) {
        const visit = visits[visitIndex];

        if (animalBelongsToSession || getRecordSessionId(visit) === resolvedSessionId) {
          await this.deleteVisit(resolvedClinicId, animal.id, visit.id);
          result.deletedVisits += 1;
          animalChanged = true;
        }
      }

      if (animalBelongsToSession) {
        await this.updateAnimal(
          animal.id,
          {
            sessionId: unassignedSession.id,
            sessionName: unassignedSession.name,
            updatedBy: "demo_user",
          },
          { clinicId: resolvedClinicId }
        );
        result.reassignedAnimals += 1;
        animalChanged = true;
      }

      if (animalChanged) {
        await this.recomputeAnimalRollup(resolvedClinicId, animal.id);
      }
    }

    await this.sessionRef(resolvedClinicId, resolvedSessionId).delete();
    await this.ensureUnassignedSession(resolvedClinicId);
    return result;
  };

  FirestoreEmbryoRepository.prototype.deleteSessionRecord = async function (clinicId, sessionId) {
    const resolvedClinicId = clinicId || this.defaultClinicId;
    const resolvedSessionId = sessionId || app.domain.modelUtils.UNASSIGNED_SESSION_ID;

    if (resolvedSessionId === app.domain.modelUtils.UNASSIGNED_SESSION_ID) {
      throw new Error("Cannot delete the unassigned session");
    }

    await this.ready();
    await this.sessionRef(resolvedClinicId, resolvedSessionId).delete();
    return true;
  };

  FirestoreEmbryoRepository.prototype.listAnimals = async function (clinicId) {
    await this.ready();

    const snapshot = await this.animalsCollection(clinicId).get();
    const animals = snapshot.docs.map((doc) => app.domain.normalizers.animal(doc.data()));

    return animals.sort((left, right) => {
      const leftTimestamp = left.lastVisitAt ? new Date(left.lastVisitAt).getTime() : 0;
      const rightTimestamp = right.lastVisitAt ? new Date(right.lastVisitAt).getTime() : 0;

      if (rightTimestamp !== leftTimestamp) {
        return rightTimestamp - leftTimestamp;
      }

      return left.animalCode.localeCompare(right.animalCode);
    });
  };

  FirestoreEmbryoRepository.prototype.animalIdentityRevisionRef = function (clinicId, sessionId) {
    return this.clinicRef(clinicId).collection("animalIdentityRevisions").doc(sessionId);
  };

  FirestoreEmbryoRepository.prototype.listAnimalsInSessionFromServer = async function (clinicId, sessionId) {
    const collection = this.animalsCollection(clinicId);
    const query = sessionId === app.domain.modelUtils.UNASSIGNED_SESSION_ID
      ? collection
      : collection.where("sessionId", "==", sessionId);
    const snapshot = await query.get({ source: "server" });
    return snapshot.docs.map((doc) => app.domain.normalizers.animal(doc.data()))
      .filter((animal) => animal.sessionId === sessionId);
  };

  FirestoreEmbryoRepository.prototype.registerAnimal = async function (payload) {
    const animal = app.domain.normalizers.animal(payload);
    const { clinicId, sessionId } = animal;
    const animalRef = this.animalRef(clinicId, animal.id);
    const revisionRef = this.animalIdentityRevisionRef(clinicId, sessionId);

    await this.ready();
    await this.getClinic(clinicId);
    return this.db.runTransaction(async (transaction) => {
      // The revision makes competing registrations and moves retry the server-side lookup.
      await transaction.get(revisionRef);
      const own = await transaction.get(animalRef);
      if (sessionId !== app.domain.modelUtils.UNASSIGNED_SESSION_ID) {
        const session = await transaction.get(this.sessionRef(clinicId, sessionId));
        if (!session.exists) {
          throw repositories.animalIdentityConflict(animal, "sessione non piu disponibile sul server");
        }
        keepValidGroup(animal, session.data());
      }
      if (own.exists) {
        repositories.assertCompatibleAnimalIdentity(animal, app.domain.normalizers.animal(own.data()));
      }

      const animals = await this.listAnimalsInSessionFromServer(clinicId, sessionId);
      const existing = repositories.findAnimalRegistration(animals, animal);
      if (existing || own.exists) {
        const winner = existing && existing.id !== animal.id
          ? await transaction.get(this.animalRef(clinicId, existing.id))
          : own;
        if (!winner.exists) {
          throw repositories.animalIdentityConflict(animal, "anagrafica modificata durante la registrazione; riprova la sincronizzazione");
        }
        const registered = app.domain.normalizers.animal(winner.data());
        repositories.assertCompatibleAnimalIdentity(animal, registered);
        return { animal: registered, created: false };
      }

      transaction.set(animalRef, animal);
      transaction.set(revisionRef, { revision: app.domain.modelUtils.createId("identity") });
      return { animal, created: true };
    });
  };

  FirestoreEmbryoRepository.prototype.createAnimal = async function (payload) {
    const animal = app.domain.normalizers.animal(payload);
    const result = await this.registerAnimal(animal);
    if (result.animal.id !== animal.id) {
      repositories.assertUniqueAnimalCode([result.animal], animal);
    }
    return result.animal;
  };

  FirestoreEmbryoRepository.prototype.restoreAnimalRecord = async function (payload, peerIds) {
    const animal = app.domain.normalizers.animal(payload);
    const { clinicId, sessionId } = animal;
    const ref = this.animalRef(clinicId, animal.id);
    await this.ready();

    return this.db.runTransaction(async (transaction) => {
      const revision = this.animalIdentityRevisionRef(clinicId, sessionId);
      await transaction.get(revision);
      const own = await transaction.get(ref);
      const previous = own.exists ? app.domain.normalizers.animal(own.data()) : null;
      const identityChanged = !previous || !repositories.sameAnimalSessionCode(previous, animal);
      if (sessionId !== app.domain.modelUtils.UNASSIGNED_SESSION_ID && (identityChanged || animal.groupId !== previous?.groupId)) {
        const session = await transaction.get(this.sessionRef(clinicId, sessionId));
        if (!session.exists) {
          throw repositories.animalIdentityConflict(animal, "sessione da ripristinare non presente sul server");
        }
        keepValidGroup(animal, session.data(), previous);
      }
      if (identityChanged) {
        const animals = await this.listAnimalsInSessionFromServer(clinicId, sessionId);
        repositories.assertRestorableAnimalCode(animals, animal, previous, peerIds);
      }
      if (identityChanged || previous.groupId !== animal.groupId) {
        transaction.set(revision, { revision: app.domain.modelUtils.createId("identity") });
      }
      transaction.set(ref, animal);
      return animal;
    });
  };

  FirestoreEmbryoRepository.prototype.updateAnimal = async function (animalId, patch, options) {
    const settings = options || {};
    const clinicId = settings.clinicId || this.defaultClinicId;
    const nextPatch = clone(patch || {});

    if (nextPatch.sessionId && !nextPatch.sessionName) {
      const session = await this.getSession(clinicId, nextPatch.sessionId);
      nextPatch.sessionName = session.name;
    }

    await this.ready();
    const animalRef = this.animalRef(clinicId, animalId);
    const { existingAnimal, normalizedAnimal } = await this.db.runTransaction(async (transaction) => {
      const document = await transaction.get(animalRef);
      if (!document.exists) {
        throw new Error(`Animal not found: ${animalId}`);
      }
      const existingAnimal = app.domain.normalizers.animal(document.data());
      const normalizedAnimal = app.domain.normalizers.animal(app.domain.helpers.mergeDeep(existingAnimal, nextPatch));
      const identityChanged = !repositories.sameAnimalSessionCode(existingAnimal, normalizedAnimal);
      const groupChanged = existingAnimal.groupId !== normalizedAnimal.groupId;
      if (identityChanged || groupChanged) {
        const sessionId = normalizedAnimal.sessionId;
        const scopes = [...new Set([existingAnimal.sessionId, sessionId])];
        const revisions = scopes.map((scope) => this.animalIdentityRevisionRef(clinicId, scope));
        await Promise.all(revisions.map((ref) => transaction.get(ref)));
        if (sessionId !== app.domain.modelUtils.UNASSIGNED_SESSION_ID && (groupChanged || normalizedAnimal.groupId)) {
          const target = await transaction.get(this.sessionRef(clinicId, sessionId));
          keepValidGroup(normalizedAnimal, target.exists ? target.data() : null, existingAnimal);
        }
        if (identityChanged && (sessionId !== app.domain.modelUtils.UNASSIGNED_SESSION_ID || sessionId === existingAnimal.sessionId)) {
          const animals = await this.listAnimalsInSessionFromServer(clinicId, sessionId);
          repositories.assertUniqueAnimalCode(animals, normalizedAnimal, existingAnimal);
        }
        revisions.forEach((ref) => transaction.set(ref, { revision: app.domain.modelUtils.createId("identity") }));
      }

      transaction.set(animalRef, normalizedAnimal);
      return { existingAnimal, normalizedAnimal };
    });

    if (existingAnimal.sessionId !== normalizedAnimal.sessionId || existingAnimal.sessionName !== normalizedAnimal.sessionName) {
      await this.updateAnimalVisitsSession(clinicId, animalId, {
        id: normalizedAnimal.sessionId,
        name: normalizedAnimal.sessionName,
      });
      await this.recomputeSessionsDateRange(clinicId, [existingAnimal.sessionId, normalizedAnimal.sessionId]);
    }

    return this.getAnimal(clinicId, animalId);
  };

  FirestoreEmbryoRepository.prototype.assignAnimalSession = async function (clinicId, animalId, sessionId) {
    const session = await this.getSession(clinicId, sessionId);

    return this.updateAnimal(
      animalId,
      {
        sessionId: session.id,
        sessionName: session.name,
        updatedBy: "demo_user",
      },
      { clinicId }
    );
  };

  FirestoreEmbryoRepository.prototype.getAnimal = async function (clinicId, animalId) {
    await this.ready();

    const snapshot = await this.animalRef(clinicId, animalId).get();

    if (!snapshot.exists) {
      throw new Error(`Animal not found: ${animalId}`);
    }

    return app.domain.normalizers.animal(snapshot.data());
  };

  FirestoreEmbryoRepository.prototype.deleteAnimal = async function (clinicId, animalId, options) {
    const visits = await this.listAnimalVisits(clinicId, animalId);
    const pregnancyChecks = await this.listPregnancyChecks(clinicId, animalId);

    if (options && options.sessionId) {
      const animal = await this.getAnimal(clinicId, animalId);
      repositories.assertAnimalDeletionScope(animal, visits, options.sessionId);
    }

    for (let index = 0; index < visits.length; index += 1) {
      await this.deleteVisit(clinicId, animalId, visits[index].id);
    }

    for (let index = 0; index < pregnancyChecks.length; index += 1) {
      await this.pregnancyChecksCollection(clinicId, animalId).doc(pregnancyChecks[index].id).delete();
    }

    await this.animalRef(clinicId, animalId).delete();
    return true;
  };

  FirestoreEmbryoRepository.prototype.deleteScopedAnimalRecord = async function (clinicId, animalId, sessionId) {
    if (!sessionId) {
      throw new Error("Sessione richiesta per l'eliminazione dell'animale");
    }
    await this.ready();
    const [animal, visitsSnapshot] = await Promise.all([
      this.getAnimal(clinicId, animalId),
      this.visitsCollection(clinicId, animalId).get(),
    ]);
    const visits = visitsSnapshot.docs.map((doc) => app.domain.normalizers.visit(doc.data()));
    repositories.assertAnimalDeletionScope(animal, visits, sessionId);

    for (const doc of visitsSnapshot.docs) {
      await this.deleteVisitDocuments(clinicId, animalId, doc.id);
    }
    await deleteCollection(this.pregnancyChecksCollection(clinicId, animalId));
    await this.animalRef(clinicId, animalId).delete();
  };

  FirestoreEmbryoRepository.prototype.listAnimalVisits = async function (clinicId, animalId) {
    await this.ready();

    const snapshot = await this.visitsCollection(clinicId, animalId).get();
    const visits = [];

    for (let index = 0; index < snapshot.docs.length; index += 1) {
      visits.push(await this.buildVisitWithRelations(clinicId, animalId, snapshot.docs[index]));
    }

    return sortByDateDesc(visits, "visitAt");
  };

  FirestoreEmbryoRepository.prototype.getVisit = async function (clinicId, animalId, visitId) {
    await this.ready();

    const snapshot = await this.visitRef(clinicId, animalId, visitId).get();

    if (!snapshot.exists) {
      throw new Error(`Visit not found: ${visitId}`);
    }

    return this.buildVisitWithRelations(clinicId, animalId, snapshot);
  };

  FirestoreEmbryoRepository.prototype.saveVisit = async function (clinicId, animalId, visitPayload) {
    const animalRecord = await this.getAnimal(clinicId, animalId);
    const normalizedVisit = app.domain.normalizers.visit(
      app.domain.helpers.mergeDeep(visitPayload || {}, {
        clinicId,
        sessionId: (visitPayload && visitPayload.sessionId) || animalRecord.sessionId,
        sessionName: (visitPayload && visitPayload.sessionName) || animalRecord.sessionName,
        animalId,
      })
    );

    await this.ready();
    const visitRef = this.visitRef(clinicId, animalId, normalizedVisit.id);
    const existingSnapshot = await visitRef.get();
    const previousSessionId = existingSnapshot.exists ? getRecordSessionId(existingSnapshot.data()) : null;

    await visitRef.set(normalizedVisit);
    await this.recomputeAnimalRollup(clinicId, animalId);
    await this.recomputeSessionsDateRange(clinicId, [previousSessionId, normalizedVisit.sessionId]);

    return this.getVisit(clinicId, animalId, normalizedVisit.id);
  };

  FirestoreEmbryoRepository.prototype.saveVisitRecord = async function (clinicId, animalId, visitPayload) {
    const normalizedVisit = normalizeVisitRecord(clinicId, animalId, visitPayload);

    await this.ready();
    await this.visitRef(clinicId, animalId, normalizedVisit.id).set(normalizedVisit);
    return clone(normalizedVisit);
  };

  FirestoreEmbryoRepository.prototype.saveVisitWithRelations = async function (clinicId, animalId, visitPayload, options) {
    const { attachments, events, previousRecord } = options;
    const normalizers = app.domain.normalizers;
    const visit = normalizeVisitRecord(clinicId, animalId, visitPayload);
    await this.ready();

    const batch = this.db.batch();
    batch.set(this.visitRef(clinicId, animalId, visit.id), visit);
    addVisitRelationWrites(batch, this.attachmentsCollection(clinicId, animalId, visit.id),
      attachments, previousRecord && previousRecord.attachments, normalizers.attachment);
    addVisitRelationWrites(batch, this.eventsCollection(clinicId, animalId, visit.id),
      events, previousRecord && previousRecord.events, normalizers.protocolEvent);
    await batch.commit();
    return clone(visit);
  };

  FirestoreEmbryoRepository.prototype.deleteVisitDocuments = async function (clinicId, animalId, visitId) {
    await Promise.all([
      deleteCollection(this.attachmentsCollection(clinicId, animalId, visitId)),
      deleteCollection(this.eventsCollection(clinicId, animalId, visitId)),
    ]);
    await this.visitRef(clinicId, animalId, visitId).delete();
  };

  FirestoreEmbryoRepository.prototype.deleteVisit = async function (clinicId, animalId, visitId) {
    await this.ready();
    const visitSnapshot = await this.visitRef(clinicId, animalId, visitId).get();
    const deletedSessionId = visitSnapshot.exists ? getRecordSessionId(visitSnapshot.data()) : null;

    await this.deleteVisitDocuments(clinicId, animalId, visitId);
    await this.recomputeAnimalRollup(clinicId, animalId);

    if (deletedSessionId) {
      await this.recomputeSessionDateRange(clinicId, deletedSessionId);
    }

    return true;
  };

  FirestoreEmbryoRepository.prototype.listPregnancyChecks = async function (clinicId, animalId) {
    await this.ready();

    const snapshot = await this.pregnancyChecksCollection(clinicId, animalId).get();
    const checks = snapshot.docs.map((doc) => app.domain.normalizers.pregnancyCheck(doc.data()));

    return sortByDateDesc(checks, "checkAt");
  };

  FirestoreEmbryoRepository.prototype.savePregnancyCheck = async function (clinicId, animalId, payload) {
    const normalizedCheck = app.domain.normalizers.pregnancyCheck(payload);

    await this.ready();
    await this.pregnancyChecksCollection(clinicId, animalId).doc(normalizedCheck.id).set(normalizedCheck);

    return clone(normalizedCheck);
  };

  FirestoreEmbryoRepository.prototype.saveVisitAttachment = async function (clinicId, animalId, visitId, payload) {
    const normalizedAttachment = app.domain.normalizers.attachment(payload);

    await this.ready();
    await this.attachmentsCollection(clinicId, animalId, visitId).doc(normalizedAttachment.id).set(normalizedAttachment);

    return clone(normalizedAttachment);
  };

  FirestoreEmbryoRepository.prototype.replaceVisitAttachments = async function (clinicId, animalId, visitId, payloads) {
    await this.ready();
    await deleteCollection(this.attachmentsCollection(clinicId, animalId, visitId));

    for (let index = 0; index < (payloads || []).length; index += 1) {
      await this.saveVisitAttachment(clinicId, animalId, visitId, payloads[index]);
    }

    const snapshot = await this.attachmentsCollection(clinicId, animalId, visitId).get();
    return snapshot.docs.map((doc) => app.domain.normalizers.attachment(doc.data()));
  };

  FirestoreEmbryoRepository.prototype.saveProtocolEvent = async function (clinicId, animalId, visitId, payload) {
    const normalizedEvent = app.domain.normalizers.protocolEvent(payload);

    await this.ready();
    await this.eventsCollection(clinicId, animalId, visitId).doc(normalizedEvent.id).set(normalizedEvent);

    return clone(normalizedEvent);
  };

  FirestoreEmbryoRepository.prototype.replaceProtocolEvents = async function (clinicId, animalId, visitId, payloads) {
    await this.ready();
    await deleteCollection(this.eventsCollection(clinicId, animalId, visitId));

    for (let index = 0; index < (payloads || []).length; index += 1) {
      await this.saveProtocolEvent(clinicId, animalId, visitId, payloads[index]);
    }

    const snapshot = await this.eventsCollection(clinicId, animalId, visitId).get();
    return sortByDateDesc(
      snapshot.docs.map((doc) => app.domain.normalizers.protocolEvent(doc.data())),
      "eventAt"
    );
  };

  FirestoreEmbryoRepository.prototype.listSyncTombstones = async function (clinicId) {
    const resolvedClinicId = clinicId || this.defaultClinicId;

    await this.ready();

    const snapshot = await this.syncTombstonesCollection(resolvedClinicId).get();
    return snapshot.docs.map((doc) => cloneTombstone(doc.data()));
  };

  FirestoreEmbryoRepository.prototype.getSyncTombstone = async function (clinicId, tombstoneKey) {
    const resolvedClinicId = clinicId || this.defaultClinicId;

    if (!tombstoneKey) {
      return null;
    }

    await this.ready();

    const snapshot = await this.syncTombstonesCollection(resolvedClinicId).doc(tombstoneKey).get();
    return snapshot.exists ? cloneTombstone(snapshot.data()) : null;
  };

  FirestoreEmbryoRepository.prototype.upsertSyncTombstone = async function (clinicId, tombstone) {
    const resolvedClinicId = clinicId || this.defaultClinicId;
    const normalizedTombstone = cloneTombstone(tombstone);

    if (!normalizedTombstone || !normalizedTombstone.key) {
      throw new Error("Invalid sync tombstone payload");
    }

    await this.ready();
    await this.syncTombstonesCollection(resolvedClinicId).doc(normalizedTombstone.key).set(normalizedTombstone);
    return normalizedTombstone;
  };

  repositories.FirestoreEmbryoRepository = FirestoreEmbryoRepository;

  repositories.isRuntimeFirestoreConfigured = function (runtimeConfig) {
    const config = runtimeConfig || (app.platform && typeof app.platform.getRuntimeConfig === "function" ? app.platform.getRuntimeConfig() : window.EmbryoRuntimeConfig) || {};
    return config.provider === "firestore" && config.firebase && config.firebase.enabled && hasFirebaseConfig(config.firebase.config);
  };
})();
