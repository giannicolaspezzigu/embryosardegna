(function () {
  const app = (window.EmbryoApp = window.EmbryoApp || {});
  const repositories = (app.repositories = app.repositories || {});

  const contractMethods = [
    "getClinic",
    "listSessions",
    "getSession",
    "createSession",
    "updateSession",
    "deleteSession",
    "listAnimals",
    "createAnimal",
    "updateAnimal",
    "assignAnimalSession",
    "deleteAnimal",
    "getAnimal",
    "listAnimalVisits",
    "getVisit",
    "saveVisit",
    "deleteVisit",
    "listPregnancyChecks",
    "savePregnancyCheck",
    "saveVisitAttachment",
    "replaceVisitAttachments",
    "saveProtocolEvent",
    "replaceProtocolEvents",
  ];

  function createNotImplementedMethod(methodName) {
    return function () {
      throw new Error(`Repository method not implemented: ${methodName}`);
    };
  }

  function getSessionId(record) {
    return record.sessionId || app.domain.modelUtils.UNASSIGNED_SESSION_ID;
  }

  function animalCodeKey(record) {
    return String(record.animalCode || "").trim().toUpperCase();
  }

  function sameAnimalSessionCode(first, second) {
    return getSessionId(first) === getSessionId(second) && animalCodeKey(first) === animalCodeKey(second);
  }

  repositories.sameAnimalSessionCode = sameAnimalSessionCode;
  repositories.animalSessionCodeKey = (animal) => JSON.stringify([getSessionId(animal), animalCodeKey(animal)]);

  repositories.assertRestorableAnimalCode = function (animals, animal, previousAnimal, peerIds) {
    const historicalPeers = new Set(peerIds || []);
    repositories.assertUniqueAnimalCode(animals.filter((record) => !historicalPeers.has(record.id)), animal, previousAnimal);
  };

  repositories.animalIdentityConflict = function (animal, detail) {
    const error = new Error(`Animale ${animal.animalCode} (${animal.sessionName || getSessionId(animal)}): ${detail}. Le visite locali sono conservate.`);
    error.code = "animal-identity-conflict";
    return error;
  };

  repositories.assertCompatibleAnimalIdentity = function (animal, existing) {
    const tag = (record) => String(record.earTag || "").trim().toUpperCase();
    if (!sameAnimalSessionCode(animal, existing) || animal.species !== existing.species ||
        (tag(animal) && tag(existing) && tag(animal) !== tag(existing)) ||
        (animal.farmId && existing.farmId && animal.farmId !== existing.farmId)) {
      throw repositories.animalIdentityConflict(animal, "identita non coincidente; verifica il codice, la specie o la marca auricolare");
    }
  };

  repositories.findAnimalRegistration = function (animals, animal) {
    const matches = animals.filter((record) => sameAnimalSessionCode(record, animal));
    if (matches.length > 1) {
      throw repositories.animalIdentityConflict(animal, "piu anagrafiche gia presenti nel server; verifica necessaria");
    }
    return matches[0] || null;
  };

  repositories.assertUniqueAnimalCode = function (animals, animal, previousAnimal) {
    if (previousAnimal && sameAnimalSessionCode(animal, previousAnimal)) {
      return;
    }

    const animalId = previousAnimal ? previousAnimal.id : animal.id;
    if (animals.some((existing) => existing.id !== animalId && sameAnimalSessionCode(existing, animal))) {
      const error = new Error("Animal code already exists in this session");
      error.code = "duplicate-animal-code";
      throw error;
    }
  };

  repositories.assertAnimalDeletionScope = function (animal, visits, sessionId) {
    if (!sessionId || (getSessionId(animal) === sessionId && visits.every((visit) => getSessionId(visit) === sessionId))) {
      return;
    }

    const error = new Error("Animal deletion would affect another session");
    error.code = "animal-deletion-outside-session";
    throw error;
  };

  repositories.contractMethods = contractMethods.slice();

  repositories.createContractSkeleton = function () {
    const skeleton = {};

    contractMethods.forEach((methodName) => {
      skeleton[methodName] = createNotImplementedMethod(methodName);
    });

    return skeleton;
  };

  repositories.assertContract = function (repository) {
    repositories.contractMethods.forEach((methodName) => {
      if (!repository || typeof repository[methodName] !== "function") {
        throw new Error(`Repository contract violation: missing method ${methodName}`);
      }
    });

    return repository;
  };
})();
