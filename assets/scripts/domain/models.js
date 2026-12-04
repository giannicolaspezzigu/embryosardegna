(function () {
  const app = (window.EmbryoApp = window.EmbryoApp || {});
  const domain = (app.domain = app.domain || {});

  function createId(prefix) {
    const randomPart = Math.random().toString(36).slice(2, 10);
    const timePart = Date.now().toString(36);
    return `${prefix}_${timePart}_${randomPart}`;
  }

  function nowIso() {
    return new Date().toISOString();
  }

  function calculateNetLutealAreaMm2(totalArea, cavityArea) {
    if (!Number.isFinite(totalArea) || !Number.isFinite(cavityArea) || cavityArea < 0 || cavityArea > totalArea) {
      return null;
    }

    // Round away floating-point noise at a finer resolution than the scan measurements.
    return Number((totalArea - cavityArea).toFixed(6));
  }

  const UNASSIGNED_SESSION_ID = "session_unassigned";
  const UNASSIGNED_SESSION_NAME = "Da assegnare";

  function createLastVisitSummaryTemplate() {
    return {
      totalFollicles: 0,
      smallFollicles: 0,
      mediumFollicles: 0,
      largeFollicles: 0,
      ovulations: 0,
      corporaLutea: 0,
      uterusTone: null,
      uterusVascularization: null,
      uterusLuminalFluid: null,
      pregnancyStatus: "unknown",
    };
  }

  function createCountsTemplate() {
    return {
      totalFollicles: 0,
      smallFollicles: 0,
      mediumFollicles: 0,
      largeFollicles: 0,
      ovulations: 0,
      corporaLutea: 0,
      cysts: 0,
      averageFollicleSizeMm: null,
      largestFollicleMm: null,
    };
  }

  function createClinicTemplate() {
    return {
      id: "",
      name: "",
      timezone: "Europe/Rome",
      defaultSpecies: ["ovine", "bovine", "caprine"],
      createdAt: nowIso(),
      schemaVersion: 2,
    };
  }

  function createSessionTemplate() {
    return {
      id: "",
      clinicId: "clinic_main",
      name: "",
      code: "",
      description: "",
      status: "active",
      startDate: null,
      endDate: null,
      notes: "",
      createdAt: nowIso(),
      updatedAt: nowIso(),
      updatedBy: "",
      deviceId: "",
      syncStatus: "pending",
      schemaVersion: 2,
    };
  }

  function createUnassignedSessionTemplate() {
    return {
      id: UNASSIGNED_SESSION_ID,
      clinicId: "clinic_main",
      name: UNASSIGNED_SESSION_NAME,
      code: "UNASSIGNED",
      description: "Sessione di appoggio per dati esistenti non ancora assegnati.",
      status: "active",
      startDate: null,
      endDate: null,
      notes: "",
      createdAt: nowIso(),
      updatedAt: nowIso(),
      updatedBy: "system",
      deviceId: "system",
      syncStatus: "synced",
      schemaVersion: 2,
    };
  }

  function createAnimalTemplate() {
    return {
      id: "",
      clinicId: "clinic_main",
      sessionId: UNASSIGNED_SESSION_ID,
      sessionName: UNASSIGNED_SESSION_NAME,
      animalCode: "",
      displayName: "",
      species: "ovine",
      breed: "",
      sex: "female",
      earTag: "",
      farmId: "",
      farmName: "",
      groupId: "",
      groupName: "",
      birthDate: null,
      lastParturitionDate: null,
      ageMonths: null,
      parity: null,
      bodyWeightKg: null,
      bodyConditionScore: null,
      lactationStatus: "unknown",
      reproductiveRole: "monitoring_only",
      status: "active",
      notes: "",
      researchTags: [],
      visitCount: 0,
      lastVisitAt: null,
      lastVisitId: null,
      lastVisitSummary: createLastVisitSummaryTemplate(),
      speciesData: {
        ovine: {
          flockRole: "",
          ramExposureDate: null,
        },
        bovine: {
          lactationNumber: null,
          daysInMilk: null,
          postpartumDays: null,
          milkYieldKg: null,
        },
      },
      extensions: {},
      createdAt: nowIso(),
      updatedAt: nowIso(),
      updatedBy: "",
      deviceId: "",
      syncStatus: "pending",
      deletedAt: null,
      schemaVersion: 2,
    };
  }

  function createUterusTemplate() {
    return {
      tone: null,
      vascularization: null,
      luminalFluid: null,
      edemaScore: null,
      textureScore: null,
      leftHornNotes: "",
      rightHornNotes: "",
      pathologyFlags: [],
    };
  }

  function createOvarySideTemplate() {
    return {
      counts: createCountsTemplate(),
      structures: [],
    };
  }

  function createVisitSummaryTemplate() {
    return {
      headline: "",
      shortText: "",
      clinicalImpression: "",
      pregnancyStatus: "unknown",
    };
  }

  function createProtocolContextTemplate() {
    return {
      programType: "unknown",
      protocolName: "",
      cycleDay: null,
      daysFromEstrus: null,
      daysFromAI: null,
      daysFromET: null,
    };
  }

  function createResearchTemplate() {
    return {
      studyId: null,
      cohort: null,
      season: "unknown",
      samplingPoint: null,
    };
  }

  function createVisitTemplate() {
    return {
      id: "",
      clinicId: "clinic_main",
      sessionId: UNASSIGNED_SESSION_ID,
      sessionName: UNASSIGNED_SESSION_NAME,
      animalId: "",
      visitAt: nowIso(),
      visitPurpose: "follicular_monitoring",
      operatorId: "",
      operatorName: "",
      bodyConditionScore: null,
      deviceId: "",
      species: "ovine",
      notes: "",
      annotationText: "",
      examMode: {
        bMode: true,
        doppler: false,
      },
      uterus: createUterusTemplate(),
      ovaries: {
        left: createOvarySideTemplate(),
        right: createOvarySideTemplate(),
        total: createCountsTemplate(),
      },
      summary: createVisitSummaryTemplate(),
      protocolContext: createProtocolContextTemplate(),
      research: createResearchTemplate(),
      extensions: {},
      createdAt: nowIso(),
      updatedAt: nowIso(),
      updatedBy: "",
      syncStatus: "pending",
      schemaVersion: 2,
    };
  }

  function createStructureTemplate() {
    return {
      id: "",
      side: "L",
      type: "follicle",
      sizeMm: null,
      clAreaMm2: null,
      clCavityAreaMm2: null,
      clNetAreaMm2: null,
      clDiameterMm: null,
      isCavitary: null,
      dopplerPerfusionScore: null,
      clockHour: null,
      position: {
        x: null,
        y: null,
        normalized: true,
      },
      source: "manual_entry",
      notes: "",
      createdAt: nowIso(),
    };
  }

  function createProtocolEventTemplate() {
    return {
      id: "",
      eventAt: nowIso(),
      type: "other",
      name: "",
      dose: "",
      unit: "",
      volumeMl: null,
      administrationDetail: "",
      route: "",
      notes: "",
      createdAt: nowIso(),
      updatedAt: nowIso(),
      updatedBy: "",
      deviceId: "",
      syncStatus: "pending",
      schemaVersion: 2,
    };
  }

  function createPregnancyCheckTemplate() {
    return {
      id: "",
      clinicId: "clinic_main",
      animalId: "",
      checkAt: nowIso(),
      method: "ultrasound",
      daysFromBreeding: null,
      pregnancyStatus: "unknown",
      embryoCount: null,
      heartbeatDetected: null,
      fetalViability: "",
      crlMm: null,
      estimatedGestationalAgeDays: null,
      notes: "",
      createdAt: nowIso(),
      updatedAt: nowIso(),
      updatedBy: "",
      deviceId: "",
      syncStatus: "pending",
      schemaVersion: 2,
    };
  }

  function createAttachmentTemplate() {
    return {
      id: "",
      type: "image",
      url: "",
      thumbnailUrl: "",
      capturedAt: nowIso(),
      label: "",
      notes: "",
      createdAt: nowIso(),
      updatedAt: nowIso(),
      updatedBy: "",
      deviceId: "",
      syncStatus: "pending",
      schemaVersion: 2,
    };
  }

  domain.modelUtils = {
    createId,
    nowIso,
    calculateNetLutealAreaMm2,
    UNASSIGNED_SESSION_ID,
    UNASSIGNED_SESSION_NAME,
  };

  domain.models = {
    createClinicTemplate,
    createSessionTemplate,
    createUnassignedSessionTemplate,
    createAnimalTemplate,
    createVisitTemplate,
    createStructureTemplate,
    createProtocolEventTemplate,
    createPregnancyCheckTemplate,
    createAttachmentTemplate,
    createCountsTemplate,
    createLastVisitSummaryTemplate,
    createUterusTemplate,
    createOvarySideTemplate,
    createVisitSummaryTemplate,
    createProtocolContextTemplate,
    createResearchTemplate,
  };
})();
