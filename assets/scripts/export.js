(function () {
  const app = (window.EmbryoApp = window.EmbryoApp || {});

  const MS_PER_DAY = 24 * 60 * 60 * 1000;
  const DAYS_PER_DECIMAL_MONTH = 30;
  const LEFT_BUCKETS = [1, 2, 2.5, 3, 3.5, 4, 4.5, 5, 5.5, 6, 6.5, 7, 8];
  const RIGHT_BUCKETS = [1, 2, 2.5, 3, 3.5, 4, 4.5, 5, 5.5, 6, 6.5, 7, 7.5];
  const STANDARD_DIAMETERS = [...new Set([...LEFT_BUCKETS, ...RIGHT_BUCKETS])].sort((a, b) => a - b);
  const PDF_FALLBACK_HOURS = [10, 2, 4, 8, 12, 6, 1, 5, 7, 11, 3, 9];
  const PDF_SIDE_HOURS = [12, 3, 6, 9];
  const PDF_LAYOUT = {
    margin: 10,
    reportHeaderHeight: 15,
    animalHeaderHeight: 24,
    cardGapX: 4,
    cardGapY: 5,
    visitCardHeight: 66,
    footerHeight: 7,
    cardsPerRow: 3,
  };
  const CL_COLUMN_WIDTH = 10.6328125;
  const OVULATION_COUNT_COLUMN_WIDTH = 12.6328125;
  const COLUMN_WIDTHS = [
    4.453125,
    26.6328125,
    16.6328125,
    27.6328125,
    13.6328125,
    10.6328125,
    16.6328125,
    12.6328125,
    8.81640625,
    8.81640625,
    8.81640625,
    8.81640625,
    8.81640625,
    8.81640625,
    8.81640625,
    8.81640625,
    8.81640625,
    8.81640625,
    8.81640625,
    8.81640625,
    8.81640625,
    12.6328125,
    8.81640625,
    8.81640625,
    8.81640625,
    8.81640625,
    8.81640625,
    8.81640625,
    8.81640625,
    8.81640625,
    8.81640625,
    8.81640625,
    8.81640625,
    8.81640625,
    8.81640625,
    10.6328125,
    10.6328125,
    10.6328125,
    10.6328125,
  ];

  const STYLES = createStyleMap();

  function createStyleMap() {
    const thinBorder = {
      top: { style: "thin" },
      left: { style: "thin" },
      bottom: { style: "thin" },
      right: { style: "thin" },
    };

    function base(fillArgb) {
      return {
        font: {
          name: "Aptos Narrow",
          size: 11,
        },
        fill: {
          type: "pattern",
          pattern: "solid",
          fgColor: { argb: fillArgb },
        },
        border: thinBorder,
        alignment: {
          horizontal: "center",
          vertical: "middle",
        },
      };
    }

    function withFont(style, size, bold, wrapText) {
      const next = cloneStyle(style);
      next.font.size = size;
      next.font.bold = Boolean(bold);
      if (wrapText) {
        next.alignment.wrapText = true;
      }
      return next;
    }

    const paleYellow = "FFFFFF99";
    const paleYellowSoft = "FFFFFFCC";
    const leftBlue = "FF83CBEB";
    const leftBlueSoft = "FFC1E5F5";
    const rightPink = "FFF2AA84";
    const rightPinkSoft = "FFE59EDD";
    const mediumYellow = "FFFFE699";
    const mediumYellowSoft = "FFFFF2CC";
    const totalGreen = "FF8ED973";
    const totalGreenSoft = "FFB4E5A2";

    return {
      row1Index: withFont(base(paleYellowSoft), 16, true, false),
      row1Header: withFont(base(paleYellowSoft), 14, true, false),
      row1Date: withFont(base(paleYellowSoft), 16, true, false),
      row1HeaderWrapped: withFont(base(paleYellowSoft), 14, true, true),
      row1DateWrapped: withFont(base(paleYellowSoft), 14, true, true),
      row1LeftGroup: withFont(base(leftBlue), 11, true, false),
      row1RightGroup: withFont(base(rightPink), 11, true, false),
      row1TotalsGroup: withFont(base(totalGreenSoft), 11, true, false),
      row2Index: withFont(base(paleYellow), 16, true, false),
      row2Header: withFont(base(paleYellow), 14, true, false),
      row2Date: base(paleYellow),
      row2Wrapped: withFont(base(paleYellow), 11, true, true),
      row2Side: withFont(base(paleYellow), 11, true, false),
      row2LeftSmall: withFont(base(leftBlue), 11, true, true),
      row2LeftMedium: withFont(base(mediumYellow), 11, true, true),
      row2LeftLarge: withFont(base(rightPinkSoft), 11, true, true),
      row2Totals: withFont(base(totalGreen), 11, true, true),
      row2Cysts: {
        ...withFont(base("FFAC2032"), 11, true, true),
        font: {name: "Aptos Narrow", size: 11, bold: true, color: {argb: "FFFFFFFF"}},
      },
      dataIndex: withFont(base(paleYellowSoft), 16, true, false),
      dataId: withFont(base(paleYellowSoft), 14, true, false),
      dataDate: Object.assign(base(paleYellowSoft), {
        numFmt: "dd/mm/yyyy hh:mm",
      }),
      dataText: base(paleYellowSoft),
      dataGroup: withFont(base(paleYellowSoft), 11, false, true),
      dataOvary: withFont(base(paleYellowSoft), 11, false, true),
      dataCysts: withFont(base("FFFFE3E3"), 11, false, true),
      dataAgeMonths: Object.assign(base(paleYellowSoft), {
        numFmt: "0.0",
      }),
      dataLeftSmall: base(leftBlueSoft),
      dataLeftMedium: base(mediumYellowSoft),
      dataLeftLarge: base(rightPinkSoft),
      dataTotals: base(totalGreenSoft),
      dataBirthDate: Object.assign(base(totalGreenSoft), {
        numFmt: "dd/mm/yyyy",
      }),
    };
  }

  function cloneStyle(style) {
    return JSON.parse(JSON.stringify(style));
  }

  function escapeHtml(value) {
    return String(value === null || value === undefined ? "" : value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function setCell(worksheet, address, value, style) {
    const cell = worksheet.getCell(address);
    cell.value = value;
    if (style) {
      cell.style = cloneStyle(style);
    }
    return cell;
  }

  function setBlankStyledCell(worksheet, address, style) {
    setCell(worksheet, address, "", style);
  }

  function columnNameFromNumber(index) {
    let columnName = "";
    let currentIndex = Number(index);

    while (currentIndex > 0) {
      const remainder = (currentIndex - 1) % 26;
      columnName = String.fromCharCode(65 + remainder) + columnName;
      currentIndex = Math.floor((currentIndex - 1) / 26);
    }

    return columnName;
  }

  function columnNumberFromName(name) {
    return [...name].reduce((number, letter) => number * 26 + letter.charCodeAt(0) - 64, 0);
  }

  function normalizeExportSize(size, buckets) {
    const numericSize = Number(size);

    if (!Number.isFinite(numericSize)) {
      return null;
    }

    const rounded = Math.round(numericSize * 2) / 2;
    let bestBucket = buckets[0];
    let bestDistance = Number.POSITIVE_INFINITY;

    for (let index = 0; index < buckets.length; index += 1) {
      const bucket = buckets[index];
      const distance = Math.abs(bucket - rounded);

      if (distance < bestDistance || (distance === bestDistance && bucket > bestBucket)) {
        bestBucket = bucket;
        bestDistance = distance;
      }
    }

    return bestBucket;
  }

  function sizeLabel(size) {
    const normalized = Number(size);

    if (!Number.isFinite(normalized)) {
      return "";
    }

    const raw = Number.isInteger(normalized) ? String(normalized) : String(normalized).replace(".", ",");
    return `F${raw}`;
  }

  function getDisplayAnimalId(animal) {
    return animal.earTag || animal.animalCode || animal.displayName || animal.id || "";
  }

  function getRecordSessionId(record) {
    return (record && record.sessionId) || app.domain.modelUtils.UNASSIGNED_SESSION_ID;
  }

  function getPostPartumDays(animal, visit) {
    const calculatedPostPartumDays = calculateDaysAtVisit(animal && animal.lastParturitionDate, visit && visit.visitAt);

    if (calculatedPostPartumDays !== "") {
      return calculatedPostPartumDays;
    }

    const sources = [
      visit && visit.protocolContext && visit.protocolContext.daysPostPartum,
      visit && visit.protocolContext && visit.protocolContext.daysPostpartum,
      visit && visit.extensions && visit.extensions.daysPostPartum,
      visit && visit.extensions && visit.extensions.daysPostpartum,
      visit && visit.research && visit.research.daysPostPartum,
      animal && animal.speciesData && animal.speciesData.bovine && animal.speciesData.bovine.postpartumDays,
      animal && animal.extensions && animal.extensions.postpartumDays,
    ];

    for (let index = 0; index < sources.length; index += 1) {
      const value = sources[index];
      if (value !== undefined && value !== null && value !== "") {
        return value;
      }
    }

    return "";
  }

  function parseVisitDateTimeForExcel(isoValue) {
    const raw = String(isoValue || "");
    const dateOnlyMatch = raw.match(/^(\d{4})-(\d{2})-(\d{2})$/);

    if (dateOnlyMatch) {
      return new Date(Date.UTC(Number(dateOnlyMatch[1]), Number(dateOnlyMatch[2]) - 1, Number(dateOnlyMatch[3]), 12, 0, 0));
    }

    const parsed = new Date(raw);
    if (Number.isNaN(parsed.getTime())) {
      return "";
    }

    return new Date(
      Date.UTC(
        parsed.getFullYear(),
        parsed.getMonth(),
        parsed.getDate(),
        parsed.getHours(),
        parsed.getMinutes(),
        parsed.getSeconds()
      )
    );
  }

  function parseDateForExcel(value) {
    const raw = String(value || "").trim();
    const dateOnlyMatch = raw.match(/^(\d{4})-(\d{2})-(\d{2})/);

    if (dateOnlyMatch) {
      return new Date(Date.UTC(Number(dateOnlyMatch[1]), Number(dateOnlyMatch[2]) - 1, Number(dateOnlyMatch[3]), 12, 0, 0));
    }

    const parsed = new Date(raw);
    if (Number.isNaN(parsed.getTime())) {
      return "";
    }

    return new Date(Date.UTC(parsed.getFullYear(), parsed.getMonth(), parsed.getDate(), 12, 0, 0));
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

  function getDaysInMonth(year, month) {
    return new Date(Date.UTC(year, month, 0)).getUTCDate();
  }

  function addMonthsClamped(parts, monthOffset) {
    const targetMonthStart = new Date(Date.UTC(parts.year, parts.month - 1 + monthOffset, 1));
    const year = targetMonthStart.getUTCFullYear();
    const month = targetMonthStart.getUTCMonth() + 1;

    return {
      year,
      month,
      day: Math.min(parts.day, getDaysInMonth(year, month)),
    };
  }

  function calculateAgeMonthsAtVisit(birthDate, visitAt) {
    const birth = getLocalDateParts(birthDate, true);
    const visit = getLocalDateParts(visitAt, false);

    if (!birth || !visit) {
      return "";
    }

    const birthDateOnly = toUtcDateOnly(birth);
    const visitDateOnly = toUtcDateOnly(visit);

    if (visitDateOnly.getTime() < birthDateOnly.getTime()) {
      return "";
    }

    let months = (visit.year - birth.year) * 12 + (visit.month - birth.month);
    let monthAnchor = addMonthsClamped(birth, months);

    if (toUtcDateOnly(monthAnchor).getTime() > visitDateOnly.getTime()) {
      months -= 1;
      monthAnchor = addMonthsClamped(birth, months);
    }

    if (months < 0) {
      return "";
    }

    const extraDays = Math.max(0, Math.round((visitDateOnly.getTime() - toUtcDateOnly(monthAnchor).getTime()) / MS_PER_DAY));
    const decimalMonths = months + extraDays / DAYS_PER_DECIMAL_MONTH;

    return Number(decimalMonths.toFixed(1));
  }

  function calculateDaysAtVisit(startDate, visitAt) {
    const start = getLocalDateParts(startDate, true);
    const visit = getLocalDateParts(visitAt, false);

    if (!start || !visit) {
      return "";
    }

    const diffMs = toUtcDateOnly(visit).getTime() - toUtcDateOnly(start).getTime();

    if (diffMs < 0) {
      return "";
    }

    return Math.round(diffMs / MS_PER_DAY);
  }

  function parseDateFilter(value, endOfDay) {
    if (!value) {
      return null;
    }

    const timePart = endOfDay ? "T23:59:59.999" : "T00:00:00.000";
    const date = new Date(`${value}${timePart}`);

    return Number.isNaN(date.getTime()) ? null : date.getTime();
  }

  function getSideStructures(visit, sideKey) {
    const ovaries = visit && visit.ovaries ? visit.ovaries : {};
    const side = ovaries[sideKey] || {};
    return Array.isArray(side.structures) ? side.structures : [];
  }

  function getSideCounts(visit, sideKey) {
    const ovaries = visit && visit.ovaries ? visit.ovaries : {};
    const side = ovaries[sideKey] || {};
    return side.counts || {};
  }

  function isFollicleStructure(structure) {
    return structure && (structure.type === "fol" || structure.type === "follicle");
  }

  function isCorpusLuteumStructure(structure) {
    return structure && (structure.type === "cl" || structure.type === "corpus_luteum");
  }

  function isOvulationStructure(structure) {
    return structure && (structure.type === "ov" || structure.type === "ovulation");
  }

  function isCystStructure(structure) {
    return structure && structure.type === "cyst";
  }

  function buildBucketMap(buckets) {
    return buckets.reduce((accumulator, bucket) => {
      accumulator[bucket] = 0;
      return accumulator;
    }, {});
  }

  function exactPositiveNumber(value) {
    if (typeof value !== "number" && (typeof value !== "string" || !/^\d+(?:[.,]\d+)?$/.test(value.trim()))) return null;
    const number = Number(typeof value === "string" ? value.trim().replace(",", ".") : value);
    return Number.isFinite(number) && number > 0 ? number : null;
  }

  function buildSideBucketCounts(visit, sideKey, buckets, useExact) {
    const result = useExact ? {} : buildBucketMap(buckets);
    const structures = getSideStructures(visit, sideKey);

    for (let index = 0; index < structures.length; index += 1) {
      const structure = structures[index];

      if (!isFollicleStructure(structure)) {
        continue;
      }

      const size = structure.sizeMm ?? structure.size;
      const bucket = useExact ? exactPositiveNumber(size) : normalizeExportSize(size, buckets);

      if (bucket !== null) result[bucket] = (result[bucket] || 0) + 1;
    }

    return result;
  }

  function getCorpusLuteumArea(structure) {
    const value =
      structure && structure.clAreaMm2 !== undefined && structure.clAreaMm2 !== null
        ? structure.clAreaMm2
        : structure && structure.clSurf !== undefined && structure.clSurf !== null
          ? structure.clSurf
          : "";
    const numericValue = Number(value);

    return Number.isFinite(numericValue) ? numericValue : "";
  }

  function buildSideCorpusLuteumAreas(visit, sideKey) {
    const structures = getSideStructures(visit, sideKey);
    const sideCounts = getSideCounts(visit, sideKey);
    const areas = [];

    for (let index = 0; index < structures.length; index += 1) {
      const structure = structures[index];

      if (isCorpusLuteumStructure(structure)) {
        areas.push(getCorpusLuteumArea(structure));
      }
    }

    const targetCount = Math.max(areas.length, Number(sideCounts.corporaLutea) || 0);

    while (areas.length < targetCount) {
      areas.push("");
    }

    return areas;
  }

  function buildCorpusLuteumAreas(visit) {
    const ovaries = visit && visit.ovaries ? visit.ovaries : {};
    const totalCounts = ovaries.total || {};
    const areas = buildSideCorpusLuteumAreas(visit, "left").concat(buildSideCorpusLuteumAreas(visit, "right"));
    const targetCount = Math.max(areas.length, Number(totalCounts.corporaLutea) || 0);

    while (areas.length < targetCount) {
      areas.push("");
    }

    return areas;
  }

  function countSideOvulations(visit, sideKey) {
    const structures = getSideStructures(visit, sideKey);
    const sideCounts = getSideCounts(visit, sideKey);
    let structureCount = 0;

    for (let index = 0; index < structures.length; index += 1) {
      if (isOvulationStructure(structures[index])) {
        structureCount += 1;
      }
    }

    return Math.max(structureCount, Number(sideCounts.ovulations) || 0);
  }

  function countVisitOvulations(visit) {
    const ovaries = visit && visit.ovaries ? visit.ovaries : {};
    const totalCounts = ovaries.total || {};
    const sideTotal = countSideOvulations(visit, "left") + countSideOvulations(visit, "right");

    return Math.max(sideTotal, Number(totalCounts.ovulations) || 0);
  }

  function buildSideSummary(visit, sideKey, follicleCounts, useExact) {
    const structures = getSideStructures(visit, sideKey);
    const sideCounts = getSideCounts(visit, sideKey);

    if (
      !structures.length &&
      !(Number(sideCounts.totalFollicles) || Number(sideCounts.corporaLutea) || Number(sideCounts.ovulations) || Number(sideCounts.cysts))
    ) {
      return "/";
    }

    let clCount = 0;
    let cavitaryClCount = 0;
    let ovulationCount = 0;
    const cystSizes = [];

    for (let index = 0; index < structures.length; index += 1) {
      const structure = structures[index];

      if (isCorpusLuteumStructure(structure)) {
        if (structure.isCavitary) {
          cavitaryClCount += 1;
        } else {
          clCount += 1;
        }
        continue;
      }

      if (isOvulationStructure(structure)) {
        ovulationCount += 1;
        continue;
      }

      if (isCystStructure(structure)) {
        cystSizes.push(exactPositiveNumber(structure.sizeMm ?? structure.size));
      }
    }

    clCount = Math.max(clCount, Number(sideCounts.corporaLutea) || 0);
    ovulationCount = Math.max(ovulationCount, Number(sideCounts.ovulations) || 0);
    const cystCount = Math.max(cystSizes.length, Number(sideCounts.cysts) || 0);

    const parts = [];

    if (cavitaryClCount) {
      parts.push(cavitaryClCount > 1 ? `${cavitaryClCount}CL cavitario` : "CL cavitario");
    }

    if (clCount) {
      parts.push(clCount > 1 ? `${clCount}CL` : "CL");
    }

    if (ovulationCount) {
      parts.push(ovulationCount > 1 ? `${ovulationCount}OV` : "OV");
    }

    if (cystCount) {
      if (useExact) {
        const measured = cystSizes.filter((size) => size !== null);
        measured.forEach((size) => parts.push(`Cisti ${formatMeasuredNumber(size)} mm`));
        const unmeasured = cystCount - measured.length;
        if (unmeasured) parts.push(`${unmeasured > 1 ? `${unmeasured} ` : ""}Cisti senza misura`);
      } else {
        parts.push(cystCount > 1 ? `${cystCount}Cisti` : "Cisti");
      }
    }

    const bucketEntries = Object.keys(follicleCounts)
      .map((key) => Number(key))
      .filter((key) => follicleCounts[key] > 0)
      .sort((left, right) => right - left);

    for (let index = 0; index < bucketEntries.length; index += 1) {
      const bucket = bucketEntries[index];
      const count = follicleCounts[bucket];
      parts.push(count > 1 ? `${count}${sizeLabel(bucket)}` : sizeLabel(bucket));
    }

    return parts.join(" ") || "/";
  }

  function sumValues(values) {
    return values.reduce((accumulator, value) => accumulator + Number(value || 0), 0);
  }

  function sumClassColumns(countMap) {
    const counts = Object.entries(countMap).map(([size, count]) => [Number(size), count]);
    return {
      small: sumValues(counts.filter(([size]) => size < 3).map(([, count]) => count)),
      medium: sumValues(counts.filter(([size]) => size >= 3 && size <= 5).map(([, count]) => count)),
      large: sumValues(counts.filter(([size]) => size > 5).map(([, count]) => count)),
    };
  }

  function getFollicleClassStyle(size, smallStyle, mediumStyle, largeStyle) {
    if (size < 3) {
      return smallStyle;
    }

    if (size <= 5) {
      return mediumStyle;
    }

    return largeStyle;
  }

  function formatMeasuredNumber(value) {
    return String(value).replace(".", ",");
  }

  function buildVolumeExportValue(visit) {
    const volumes = (visit.events || []).map((event) => exactPositiveNumber(event.volumeMl) ??
      (/^ml$/i.test(String(event.unit || "").trim()) ? exactPositiveNumber(event.dose) : null)).filter((volume) => volume !== null);
    if (volumes.length === 1) return volumes[0];
    return volumes.map(formatMeasuredNumber).join("; ");
  }

  function countVisitCysts(visit) {
    const sideCounts = ["left", "right"].map((side) => Math.max(
      getSideStructures(visit, side).filter(isCystStructure).length,
      Number(getSideCounts(visit, side).cysts) || 0
    ));
    return Math.max(sumValues(sideCounts), Number(visit.ovaries?.total?.cysts) || 0);
  }

  function buildAnimalExportRecord(animal) {
    return {
      animalId: getDisplayAnimalId(animal),
      birthDate: parseDateForExcel(animal && animal.birthDate),
      animalBodyConditionScore:
        animal && animal.bodyConditionScore !== null && animal.bodyConditionScore !== undefined ? animal.bodyConditionScore : "",
    };
  }

  function buildVisitExportRecord(animal, visit, useExact) {
    const leftCounts = buildSideBucketCounts(visit, "left", LEFT_BUCKETS, useExact);
    const rightCounts = buildSideBucketCounts(visit, "right", RIGHT_BUCKETS, useExact);
    const leftClassCounts = sumClassColumns(leftCounts);
    const rightClassCounts = sumClassColumns(rightCounts);
    const totalFollicles = sumValues(Object.values(leftCounts)) + sumValues(Object.values(rightCounts));
    const smallFollicles = leftClassCounts.small + rightClassCounts.small;
    const mediumFollicles = leftClassCounts.medium + rightClassCounts.medium;
    const largeFollicles = leftClassCounts.large + rightClassCounts.large;
    const ovulationCount = countVisitOvulations(visit);

    return {
      rawVisit: visit,
      ...buildAnimalExportRecord(animal),
      ageMonthsAtVisit: calculateAgeMonthsAtVisit(animal && animal.birthDate, visit && visit.visitAt),
      visitDateTime: parseVisitDateTimeForExcel(visit.visitAt),
      visitPurpose: visit && visit.visitPurpose ? visit.visitPurpose : "",
      operatorName: visit && visit.operatorName ? visit.operatorName : "",
      programType: visit && visit.protocolContext && visit.protocolContext.programType ? visit.protocolContext.programType : "",
      protocolName: visit && visit.protocolContext && visit.protocolContext.protocolName ? visit.protocolContext.protocolName : "",
      postPartumDays: getPostPartumDays(animal, visit),
      leftSummary: buildSideSummary(visit, "left", leftCounts, useExact),
      rightSummary: buildSideSummary(visit, "right", rightCounts, useExact),
      leftCounts,
      rightCounts,
      totalFollicles,
      smallFollicles,
      mediumFollicles,
      largeFollicles,
      corpusLuteumAreas: buildCorpusLuteumAreas(visit),
      ovulationCount: ovulationCount || "",
      ...(useExact ? { volume: buildVolumeExportValue(visit), cystCount: countVisitCysts(visit) } : {}),
    };
  }

  function formulaForColumns(columns, rowNumber) {
    return columns.map((column) => `${column}${rowNumber}`).join("+");
  }

  function buildExportLayout(groups, includeGroup = false) {
    let maxCorpusLuteaCount = 0;
    const leftSizes = new Set(includeGroup ? STANDARD_DIAMETERS : LEFT_BUCKETS);
    const rightSizes = new Set(includeGroup ? STANDARD_DIAMETERS : RIGHT_BUCKETS);

    (groups || []).forEach((group) => {
      (group.visits || []).forEach((record) => {
        maxCorpusLuteaCount = Math.max(maxCorpusLuteaCount, (record.corpusLuteumAreas || []).length);
        if (includeGroup) {
          Object.keys(record.leftCounts).forEach((size) => leftSizes.add(Number(size)));
          Object.keys(record.rightCounts).forEach((size) => rightSizes.add(Number(size)));
        }
      });
    });

    const leftDiameters = [...leftSizes].sort((a, b) => a - b);
    const rightDiameters = [...rightSizes].sort((a, b) => a - b);
    const firstLeftColumn = columnNumberFromName(includeGroup ? "K" : "I");
    const firstRightColumn = firstLeftColumn + leftDiameters.length + 1;
    const firstTotalsColumn = firstRightColumn + rightDiameters.length;
    const firstDynamicColumn = firstTotalsColumn + 4;
    const toColumns = (sizes, first) => sizes.map((_, index) => columnNameFromNumber(first + index));
    const column = (name) => {
      if (!includeGroup) return name;
      const index = columnNumberFromName(name);
      if (index <= 8) return columnNameFromNumber(index + (index <= 2 ? 1 : 2));
      if (name === "V") return columnNameFromNumber(firstRightColumn - 1);
      return columnNameFromNumber(firstTotalsColumn + index - columnNumberFromName("AJ"));
    };
    const clColumns = [];

    for (let index = 0; index < maxCorpusLuteaCount; index += 1) {
      clColumns.push(columnNameFromNumber(firstDynamicColumn + index));
    }

    return {
      includeGroup,
      column,
      leftDiameters,
      rightDiameters,
      leftColumns: toColumns(leftDiameters, firstLeftColumn),
      rightColumns: toColumns(rightDiameters, firstRightColumn),
      firstDynamicColumn,
      clColumns,
      ovulationCountColumn: columnNameFromNumber(firstDynamicColumn + clColumns.length),
      cystColumn: includeGroup ? columnNameFromNumber(firstDynamicColumn + clColumns.length + 1) : null,
    };
  }

  function applyDynamicColumnWidths(worksheet, layout) {
    const exportLayout = layout || buildExportLayout([]);

    exportLayout.clColumns.forEach((_, index) => {
      worksheet.getColumn(exportLayout.firstDynamicColumn + index).width = CL_COLUMN_WIDTH;
    });
    worksheet.getColumn(exportLayout.ovulationCountColumn).width = OVULATION_COUNT_COLUMN_WIDTH;
    if (exportLayout.cystColumn) worksheet.getColumn(exportLayout.cystColumn).width = 10;
  }

  function writeClinicalBands(worksheet, layout) {
    const band = (first, last, label, style) => {
      worksheet.mergeCells(`${first}1:${last}1`);
      setCell(worksheet, `${first}1`, label, style);
    };
    band("A", "C", "CAPO E TRATTAMENTO", STYLES.row1Header);
    band("D", "I", "DATI CLINICI", STYLES.row1Header);
    band(layout.column("AJ"), layout.ovulationCountColumn, "TOTALI E RILIEVI", STYLES.row1TotalsGroup);
    worksheet.getRow(1).height = 23;
    worksheet.getRow(2).height = 34.5;
  }

  function writeHeaderRows(worksheet, layout) {
    const exportLayout = layout || buildExportLayout([]);
    const column = exportLayout.column;
    const header = (name, row, value, style) => setCell(worksheet, `${column(name)}${row}`, value, style);

    worksheet.properties.defaultRowHeight = exportLayout.includeGroup ? 18 : 21;
    worksheet.views = exportLayout.includeGroup
      ? [{state: "frozen", xSplit: 3, ySplit: 2, topLeftCell: "D3", showGridLines: false, zoomScale: 75}]
      : [{state: "frozen", ySplit: 1, topLeftCell: "A2", zoomScale: 70}];

    ["A", "B", "C", "D", "E", "F", "G", "H", "V", "AJ", "AK", "AL", "AM"].forEach((name) => {
      worksheet.getColumn(column(name)).width = COLUMN_WIDTHS[columnNumberFromName(name) - 1];
    });
    [...exportLayout.leftColumns, ...exportLayout.rightColumns].forEach((name) => {
      worksheet.getColumn(name).width = exportLayout.includeGroup ? 7.25 : COLUMN_WIDTHS[columnNumberFromName("I") - 1];
    });
    applyDynamicColumnWidths(worksheet, exportLayout);

    const leftHeaderEnd = exportLayout.includeGroup ? exportLayout.leftColumns.at(-1) : "T";
    const rightHeaderEnd = exportLayout.includeGroup ? exportLayout.rightColumns.at(-1) : "AH";
    worksheet.mergeCells(`${exportLayout.leftColumns[0]}1:${leftHeaderEnd}1`);
    worksheet.mergeCells(`${exportLayout.rightColumns[0]}1:${rightHeaderEnd}1`);

    const identificationHeaders = [
      ["A", "n", STYLES.row1Index, STYLES.row2Index],
      ["B", "ID capo", STYLES.row1Header, STYLES.row2Header],
      ["C", "Data di nascita", STYLES.row1HeaderWrapped, STYLES.row2Wrapped],
      ["D", "Data e ora ecografia", STYLES.row1DateWrapped, STYLES.row2Wrapped],
      ["E", "Eta mesi", STYLES.row1HeaderWrapped, STYLES.row2Wrapped],
      ["F", "BCS", STYLES.row1HeaderWrapped, STYLES.row2Wrapped],
      ["G", "Giorni da ultimo parto", STYLES.row1HeaderWrapped, STYLES.row2Wrapped],
    ];
    for (const [name, value, row1Style, row2Style] of identificationHeaders) {
      header(name, 1, exportLayout.includeGroup ? "" : value, row1Style);
      const legacyRow2Style = name === "C" || name === "D" ? STYLES.row2Date : name === "A" ? STYLES.row2Index : STYLES.row2Header;
      header(name, 2, exportLayout.includeGroup ? value : "", exportLayout.includeGroup ? row2Style : legacyRow2Style);
    }
    if (exportLayout.includeGroup) {
      [["A",23],["B",6],["C",12],["D",22],["F",22],["G",10.5],["H",8],["I",15],
        [column("H"),26],[column("V"),26]].forEach(([name, width]) => {
        worksheet.getColumn(name).width = width;
      });
      setBlankStyledCell(worksheet, "A1", STYLES.row1Header);
      setCell(worksheet, "A2", "TRT/Gruppo", STYLES.row2Header);
      setBlankStyledCell(worksheet, "D1", STYLES.row1Header);
      setCell(worksheet, "D2", "Volume somministrato (mL)", STYLES.row2Wrapped);
    }
    header("H", 1, "", STYLES.row1Header);
    setCell(worksheet, `${exportLayout.leftColumns[0]}1`, "OVAIO SINISTRO", STYLES.row1LeftGroup);
    setCell(worksheet, `${exportLayout.rightColumns[0]}1`, "OVAIO DESTRO", STYLES.row1RightGroup);
    if (!exportLayout.includeGroup) {
      setBlankStyledCell(worksheet, "U1", STYLES.row1LeftGroup);
      setBlankStyledCell(worksheet, "AI1", STYLES.row1RightGroup);
    }

    worksheet.getRow(1).height = 34.5;
    worksheet.getRow(2).height = 43.5;

    header("H", 2, "Ovaio SX", STYLES.row2Side);

    exportLayout.leftColumns.forEach((name, index) => {
      const size = exportLayout.leftDiameters[index];
      const style = getFollicleClassStyle(size, STYLES.row2LeftSmall, STYLES.row2LeftMedium, STYLES.row2LeftLarge);
      setCell(worksheet, `${name}2`, sizeLabel(size), style);
    });

    header("V", 2, "Ovaio DX", STYLES.row2Side);

    exportLayout.rightColumns.forEach((name, index) => {
      const size = exportLayout.rightDiameters[index];
      const style = getFollicleClassStyle(size, STYLES.row2LeftSmall, STYLES.row2LeftMedium, STYLES.row2LeftLarge);
      setCell(worksheet, `${name}2`, sizeLabel(size), style);
    });

    header("AJ", 2, "Follicoli totali", STYLES.row2Totals);
    header("AK", 2, "Follicoli piccoli <3 mm", STYLES.row2LeftSmall);
    header("AL", 2, "Follicoli medi 3-5 mm", STYLES.row2LeftMedium);
    header("AM", 2, "Follicoli grandi >5 mm", STYLES.row2LeftLarge);

    exportLayout.clColumns.forEach((column, index) => {
      setBlankStyledCell(worksheet, `${column}1`, STYLES.row1Header);
      setCell(worksheet, `${column}2`, `CL${index + 1}\nmm^2`, STYLES.row2Totals);
    });
    setBlankStyledCell(worksheet, `${exportLayout.ovulationCountColumn}1`, STYLES.row1Header);
    setCell(worksheet, `${exportLayout.ovulationCountColumn}2`, "Ovulazioni", STYLES.row2Totals);
    if (exportLayout.cystColumn) {
      setBlankStyledCell(worksheet, `${exportLayout.cystColumn}1`, STYLES.row1Header);
      setCell(worksheet, `${exportLayout.cystColumn}2`, "CISTI", STYLES.row2Cysts);
      writeClinicalBands(worksheet, exportLayout);
    }
  }

  function styleClinicalRow(worksheet, number, record, firstOfAnimal) {
    const row = worksheet.getRow(number);
    const length = Math.max(record.leftSummary?.length || 0, record.rightSummary?.length || 0);
    if (length > 28) row.height = Math.ceil(length / 27) * 13 + 5;
    if (firstOfAnimal && number > 3) {
      row.eachCell({includeEmpty: true}, (cell) => {
        cell.border = {...cell.border, top: {style: "medium", color: {argb: "FF778997"}}};
      });
    }
  }

  function writeDataRow(worksheet, rowNumber, record, animalIndex, showAnimalHeaders, layout) {
    const exportLayout = layout || buildExportLayout([]);
    const data = record || {};
    const hasVisit = Boolean(data.rawVisit);
    const cell = (column, value, style) => setCell(worksheet, `${exportLayout.column(column)}${rowNumber}`, value, style);

    if (exportLayout.includeGroup) {
      setCell(worksheet, `A${rowNumber}`, data.groupName || "", STYLES.dataGroup);
      setCell(worksheet, `D${rowNumber}`, data.volume ?? "", STYLES.dataText);
    }
    cell("A", showAnimalHeaders ? animalIndex : "", STYLES.dataIndex);
    cell("B", showAnimalHeaders ? data.animalId : "", STYLES.dataId);
    cell("C", showAnimalHeaders ? data.birthDate || "" : "", STYLES.dataBirthDate);
    cell("D", data.visitDateTime || "", STYLES.dataDate);
    cell("E", data.ageMonthsAtVisit ?? "", STYLES.dataAgeMonths);
    cell("F", showAnimalHeaders ? data.animalBodyConditionScore : "", STYLES.dataText);
    cell("G", data.postPartumDays ?? "", STYLES.dataText);
    cell("H", data.leftSummary ?? "", exportLayout.includeGroup ? STYLES.dataOvary : STYLES.dataText);

    exportLayout.leftColumns.forEach((name, index) => {
      const size = exportLayout.leftDiameters[index];
      const style = getFollicleClassStyle(size, STYLES.dataLeftSmall, STYLES.dataLeftMedium, STYLES.dataLeftLarge);
      setCell(worksheet, `${name}${rowNumber}`, hasVisit ? data.leftCounts[size] || 0 : "", style);
    });

    cell("V", data.rightSummary ?? "", exportLayout.includeGroup ? STYLES.dataOvary : STYLES.dataText);

    exportLayout.rightColumns.forEach((name, index) => {
      const size = exportLayout.rightDiameters[index];
      const style = getFollicleClassStyle(size, STYLES.dataLeftSmall, STYLES.dataLeftMedium, STYLES.dataLeftLarge);
      setCell(worksheet, `${name}${rowNumber}`, hasVisit ? data.rightCounts[size] || 0 : "", style);
    });

    const ovarianColumns = (includesSize) => exportLayout.leftColumns.filter((_, index) => includesSize(exportLayout.leftDiameters[index]))
      .concat(exportLayout.rightColumns.filter((_, index) => includesSize(exportLayout.rightDiameters[index])));
    const total = (column, metric, columns, style) => {
      cell(column, hasVisit ? {formula: formulaForColumns(columns, rowNumber), result: data[metric]} : "", style);
    };
    total("AJ", "totalFollicles", ovarianColumns(() => true), STYLES.dataTotals);
    total("AK", "smallFollicles", ovarianColumns((size) => size < 3), STYLES.dataLeftSmall);
    total("AL", "mediumFollicles", ovarianColumns((size) => size >= 3 && size <= 5), STYLES.dataLeftMedium);
    total("AM", "largeFollicles", ovarianColumns((size) => size > 5), STYLES.dataLeftLarge);

    exportLayout.clColumns.forEach((column, index) => {
      const value = data.corpusLuteumAreas?.[index];
      setCell(worksheet, `${column}${rowNumber}`, value === undefined ? "" : value, STYLES.dataTotals);
    });
    setCell(worksheet, `${exportLayout.ovulationCountColumn}${rowNumber}`, data.ovulationCount || "", STYLES.dataTotals);
    if (exportLayout.cystColumn) {
      setCell(worksheet, `${exportLayout.cystColumn}${rowNumber}`, data.cystCount || "", STYLES.dataCysts);
    }
  }

  function writeSeparatorRow(worksheet, rowNumber, layout) {
    writeDataRow(worksheet, rowNumber, null, null, false, layout);
  }

  function sortAnimalsForExport(animals) {
    return animals.slice().sort((left, right) => {
      return getDisplayAnimalId(left).localeCompare(getDisplayAnimalId(right), "it");
    });
  }

  function sortVisitsForExport(visits) {
    return visits.slice().sort((left, right) => {
      return new Date(left.visitAt).getTime() - new Date(right.visitAt).getTime();
    });
  }

  function buildExportFiltersFromDom() {
    const refs = app.dom.refs;

    return {
      sessionId: refs.exportSessionInput.value || "all",
      dateFrom: refs.exportDateFromInput.value || "",
      dateTo: refs.exportDateToInput.value || "",
      farmName: refs.exportFarmInput.value || "all",
      operatorName: refs.exportOperatorInput.value.trim().toLowerCase(),
    };
  }

  function matchesExportFilters(animal, visit, filters) {
    const settings = filters || {};
    const visitTimestamp = new Date(visit.visitAt).getTime();
    const dateFrom = parseDateFilter(settings.dateFrom, false);
    const dateTo = parseDateFilter(settings.dateTo, true);

    if (settings.sessionId && settings.sessionId !== "all") {
      const animalSessionId = getRecordSessionId(animal);
      const visitSessionId = getRecordSessionId(visit);

      if (animalSessionId !== settings.sessionId && visitSessionId !== settings.sessionId) {
        return false;
      }
    }

    if (dateFrom !== null && (!Number.isFinite(visitTimestamp) || visitTimestamp < dateFrom)) {
      return false;
    }

    if (dateTo !== null && (!Number.isFinite(visitTimestamp) || visitTimestamp > dateTo)) {
      return false;
    }

    if (settings.farmName && settings.farmName !== "all" && (animal.farmName || "") !== settings.farmName) {
      return false;
    }

    if (settings.operatorName && String(visit.operatorName || "").toLowerCase().indexOf(settings.operatorName) < 0) {
      return false;
    }

    return true;
  }

  async function collectExportGroups(filters, { includeGroup = false, includeUnvisited = false } = {}) {
    const repository = app.data.repository;
    const clinicId = app.data.activeClinicId;
    const animals = sortAnimalsForExport(await repository.listAnimals(clinicId));
    const sessions = includeGroup ? new Map((await repository.listSessions(clinicId)).map((session) => [session.id, session])) : null;
    const groups = [];

    for (let index = 0; index < animals.length; index += 1) {
      const animal = animals[index];
      const sessionId = getRecordSessionId(animal);
      const sessionGroups = sessions?.get(sessionId)?.groups;
      const groupName = Array.isArray(sessionGroups) && animal.groupId
        ? sessionGroups.find((group) => group.id === animal.groupId)?.name || ""
        : "";
      const allVisits = await repository.listAnimalVisits(clinicId, animal.id);
      const visits = sortVisitsForExport(allVisits).filter((visit) => {
        return matchesExportFilters(animal, visit, filters);
      });

      if (!visits.length) {
        if (includeUnvisited && !allVisits.length && matchesExportFilters(animal, { sessionId }, filters)) {
          groups.push({ animal, groupName, visits: [] });
        }
        continue;
      }

      groups.push({
        animal,
        groupName: visits.every((visit) => getRecordSessionId(visit) === sessionId) ? groupName : "",
        visits: visits.map((visit) => ({
          ...buildVisitExportRecord(animal, visit, includeGroup),
          groupName: getRecordSessionId(visit) === sessionId ? groupName : "",
        })),
      });
    }

    return groups;
  }

  function downloadWorkbookBuffer(buffer, fileName) {
    const blob = new Blob([buffer], {
      type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");

    link.href = url;
    link.download = fileName;
    link.click();

    setTimeout(() => {
      URL.revokeObjectURL(url);
    }, 0);
  }

  function buildExportDateStamp() {
    const now = new Date();
    const yyyy = String(now.getFullYear());
    const mm = String(now.getMonth() + 1).padStart(2, "0");
    const dd = String(now.getDate()).padStart(2, "0");
    return `${yyyy}-${mm}-${dd}`;
  }

  function sanitizeFileNameSegment(value) {
    return String(value || "")
      .replace(/[<>:"/\\|?*\u0000-\u001F]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  function ensureExcelExtension(fileName) {
    const normalized = String(fileName || "").trim();

    if (!normalized) {
      return "";
    }

    return /\.xlsx$/i.test(normalized) ? normalized : `${normalized}.xlsx`;
  }

  function buildSuggestedFileName(filters) {
    const settings = filters || {};

    if (settings.sessionId && settings.sessionId !== "all") {
      const sessions = app.state.workspace.sessions || [];
      const session = sessions.find((candidate) => candidate.id === settings.sessionId);
      const sessionName = sanitizeFileNameSegment(session && session.name ? session.name : "");

      if (sessionName) {
        return ensureExcelExtension(sessionName);
      }
    }

    return `embryosardegna_follicoli_${buildExportDateStamp()}.xlsx`;
  }

  async function saveWorkbookBuffer(buffer, fileName) {
    const normalizedFileName = ensureExcelExtension(sanitizeFileNameSegment(fileName));

    if (typeof window.showSaveFilePicker === "function") {
      try {
        const fileHandle = await window.showSaveFilePicker({
          suggestedName: normalizedFileName,
          types: [
            {
              description: "Excel Workbook",
              accept: {
                "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": [".xlsx"],
              },
            },
          ],
        });
        const writable = await fileHandle.createWritable();

        await writable.write(buffer);
        await writable.close();
        return true;
      } catch (error) {
        if (error && error.name === "AbortError") {
          return false;
        }

        throw error;
      }
    }

    downloadWorkbookBuffer(buffer, normalizedFileName);
    return true;
  }

  function ensurePdfExtension(fileName) {
    const normalized = String(fileName || "").trim();

    if (!normalized) {
      return "";
    }

    return /\.pdf$/i.test(normalized) ? normalized : `${normalized}.pdf`;
  }

  function buildSuggestedVisitImagesFileName(filters) {
    const settings = filters || {};

    if (settings.sessionId && settings.sessionId !== "all") {
      const sessions = app.state.workspace.sessions || [];
      const session = sessions.find((candidate) => candidate.id === settings.sessionId);
      const sessionName = sanitizeFileNameSegment(session && session.name ? session.name : "");

      if (sessionName) {
        return ensurePdfExtension(`${sessionName}_immagini_visite`);
      }
    }

    return `embryosardegna_immagini_visite_${buildExportDateStamp()}.pdf`;
  }

  function downloadPdfBuffer(buffer, fileName) {
    const blob = new Blob([buffer], {
      type: "application/pdf",
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");

    link.href = url;
    link.download = fileName;
    link.click();

    setTimeout(() => {
      URL.revokeObjectURL(url);
    }, 0);
  }

  async function savePdfBuffer(buffer, fileName) {
    const normalizedFileName = ensurePdfExtension(sanitizeFileNameSegment(fileName));

    if (typeof window.showSaveFilePicker === "function") {
      try {
        const fileHandle = await window.showSaveFilePicker({
          suggestedName: normalizedFileName,
          types: [
            {
              description: "PDF",
              accept: {
                "application/pdf": [".pdf"],
              },
            },
          ],
        });
        const writable = await fileHandle.createWritable();

        await writable.write(buffer);
        await writable.close();
        return true;
      } catch (error) {
        if (error && error.name === "AbortError") {
          return false;
        }

        throw error;
      }
    }

    downloadPdfBuffer(buffer, normalizedFileName);
    return true;
  }

  function toFiniteNumber(value) {
    if (value === null || value === undefined || value === "") {
      return null;
    }

    const numericValue = Number(value);
    return Number.isFinite(numericValue) ? numericValue : null;
  }

  function clampPdfNumber(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

  function formatPdfDateOnly(value) {
    if (!value) {
      return "-";
    }

    const date = value instanceof Date ? value : new Date(value);

    if (Number.isNaN(date.getTime())) {
      return "-";
    }

    return date.toLocaleDateString("it-IT", {
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
    });
  }

  function formatPdfDateTime(value) {
    if (app.utils && typeof app.utils.formatShortDateTime === "function") {
      return app.utils.formatShortDateTime(value);
    }

    return formatPdfDateOnly(value);
  }

  function humanizePdfEnum(mapName, value, fallbackValue) {
    if (app.utils && typeof app.utils.humanizeEnum === "function" && app.config && app.config[mapName]) {
      return app.utils.humanizeEnum(app.config[mapName], value, fallbackValue);
    }

    return value || fallbackValue || "-";
  }

  function textOrDash(value) {
    if (value === null || value === undefined || value === "") {
      return "-";
    }

    return String(value);
  }

  function truncatePdfText(doc, value, maxWidth) {
    const rawText = textOrDash(value);

    if (doc.getTextWidth(rawText) <= maxWidth) {
      return rawText;
    }

    let nextText = rawText;
    while (nextText.length > 0 && doc.getTextWidth(`${nextText}...`) > maxWidth) {
      nextText = nextText.slice(0, -1);
    }

    return nextText ? `${nextText}...` : "";
  }

  function getPdfPageWidth(doc) {
    return typeof doc.internal.pageSize.getWidth === "function" ? doc.internal.pageSize.getWidth() : doc.internal.pageSize.width;
  }

  function getPdfPageHeight(doc) {
    return typeof doc.internal.pageSize.getHeight === "function" ? doc.internal.pageSize.getHeight() : doc.internal.pageSize.height;
  }

  function setPdfTextColor(doc, color) {
    doc.setTextColor(color[0], color[1], color[2]);
  }

  function setPdfDrawColor(doc, color) {
    doc.setDrawColor(color[0], color[1], color[2]);
  }

  function setPdfFillColor(doc, color) {
    doc.setFillColor(color[0], color[1], color[2]);
  }

  function normalizePdfStructureType(type) {
    if (type === "fol" || type === "follicle") {
      return "follicle";
    }

    if (type === "ov" || type === "ovulation") {
      return "ovulation";
    }

    if (type === "cl" || type === "corpus_luteum") {
      return "corpus_luteum";
    }

    if (type === "cyst") {
      return "cyst";
    }

    return "other";
  }

  function summarizePdfPreviewStructures(structures) {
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
      const type = normalizePdfStructureType(structure.type);

      if (type === "follicle") {
        const size = toFiniteNumber(structure.sizeMm) || toFiniteNumber(structure.size);
        summary.totalFollicles += 1;

        if (size !== null) {
          if (size < 3) {
            summary.smallFollicles += 1;
          } else if (size <= 5) {
            summary.mediumFollicles += 1;
          } else {
            summary.largeFollicles += 1;
          }
        }

        return;
      }

      if (type === "ovulation") {
        summary.ovulations += 1;
        return;
      }

      if (type === "corpus_luteum") {
        summary.corporaLutea += 1;
        return;
      }

      if (type === "cyst") {
        summary.cysts += 1;
      }
    });

    return summary;
  }

  function representativePdfFollicleSize(category, counts, index) {
    if (category === "small") {
      return index % 2 === 0 ? 2 : 2.5;
    }

    if (category === "medium") {
      return index % 2 === 0 ? 4 : 5;
    }

    const largest = toFiniteNumber(counts.largestFollicleMm);
    return largest !== null ? Math.max(5.5, largest - index * 0.5) : 6;
  }

  function pushSyntheticPdfStructures(structures, side, type, count, factory) {
    for (let index = 0; index < count; index += 1) {
      const nextIndex = structures.length;
      structures.push(
        Object.assign(
          {
            side,
            type,
            clockHour: PDF_FALLBACK_HOURS[nextIndex % PDF_FALLBACK_HOURS.length],
            syntheticPreview: true,
          },
          factory ? factory(index) : {}
        )
      );
    }
  }

  function buildPdfStructuresForSide(visit, sideKey, side) {
    const sideRecord = visit && visit.ovaries && visit.ovaries[sideKey] ? visit.ovaries[sideKey] : {};
    const counts = sideRecord.counts || {};
    const structures = Array.isArray(sideRecord.structures)
      ? sideRecord.structures.map((structure) => Object.assign({ side }, structure))
      : [];
    const initial = summarizePdfPreviewStructures(structures);

    pushSyntheticPdfStructures(
      structures,
      side,
      "follicle",
      Math.max(0, (toFiniteNumber(counts.smallFollicles) || 0) - initial.smallFollicles),
      (index) => ({ sizeMm: representativePdfFollicleSize("small", counts, index) })
    );

    pushSyntheticPdfStructures(
      structures,
      side,
      "follicle",
      Math.max(0, (toFiniteNumber(counts.mediumFollicles) || 0) - initial.mediumFollicles),
      (index) => ({ sizeMm: representativePdfFollicleSize("medium", counts, index) })
    );

    pushSyntheticPdfStructures(
      structures,
      side,
      "follicle",
      Math.max(0, (toFiniteNumber(counts.largeFollicles) || 0) - initial.largeFollicles),
      (index) => ({ sizeMm: representativePdfFollicleSize("large", counts, index) })
    );

    const afterFollicleBuckets = summarizePdfPreviewStructures(structures);
    pushSyntheticPdfStructures(
      structures,
      side,
      "follicle",
      Math.max(0, (toFiniteNumber(counts.totalFollicles) || 0) - afterFollicleBuckets.totalFollicles),
      () => ({ sizeMm: 4 })
    );

    const afterFollicles = summarizePdfPreviewStructures(structures);
    pushSyntheticPdfStructures(structures, side, "ovulation", Math.max(0, (toFiniteNumber(counts.ovulations) || 0) - afterFollicles.ovulations));
    pushSyntheticPdfStructures(
      structures,
      side,
      "corpus_luteum",
      Math.max(0, (toFiniteNumber(counts.corporaLutea) || 0) - afterFollicles.corporaLutea)
    );
    pushSyntheticPdfStructures(
      structures,
      side,
      "cyst",
      Math.max(0, (toFiniteNumber(counts.cysts) || 0) - afterFollicles.cysts),
      () => ({ sizeMm: app.sessionGroups ? null : 8 })
    );

    return structures;
  }

  function getPdfClockPosition(clockHour, index, rect) {
    const hour = toFiniteNumber(clockHour) || PDF_FALLBACK_HOURS[index % PDF_FALLBACK_HOURS.length];
    const angle = (hour / 12) * Math.PI * 2 - Math.PI / 2;

    return {
      x: rect.centerX + rect.radiusX * 0.58 * Math.cos(angle),
      y: rect.centerY + rect.radiusY * 0.58 * Math.sin(angle),
    };
  }

  function getPdfStructurePosition(structure, index, rect) {
    const position = structure.position || {};
    const positionX = toFiniteNumber(position.x);
    const positionY = toFiniteNumber(position.y);

    if (position.normalized && positionX !== null && positionY !== null) {
      return {
        x: rect.x + clampPdfNumber(positionX * rect.width, rect.width * 0.12, rect.width * 0.88),
        y: rect.y + clampPdfNumber(positionY * rect.height, rect.height * 0.2, rect.height * 0.88),
      };
    }

    const rawX = positionX !== null ? positionX : toFiniteNumber(structure.x);
    const rawY = positionY !== null ? positionY : toFiniteNumber(structure.y);

    if (rawX !== null && rawY !== null) {
      const scaledX = rawX <= 1 ? rawX * rect.width : (rawX / 280) * rect.width;
      const scaledY = rawY <= 1 ? rawY * rect.height : (rawY / 220) * rect.height;

      return {
        x: rect.x + clampPdfNumber(scaledX, rect.width * 0.12, rect.width * 0.88),
        y: rect.y + clampPdfNumber(scaledY, rect.height * 0.2, rect.height * 0.88),
      };
    }

    return getPdfClockPosition(structure.clockHour, index, rect);
  }

  function drawPdfStructure(doc, structure, side, index, rect) {
    const type = normalizePdfStructureType(structure.type);
    const position = getPdfStructurePosition(structure, index, rect);
    const sideColor = side === "L" ? [0, 154, 117] : [38, 128, 202];

    if (type === "follicle") {
      const size = toFiniteNumber(structure.sizeMm) || toFiniteNumber(structure.size) || 4;
      const radius = clampPdfNumber(size * 0.38, 1.45, 4);
      const fontSize = clampPdfNumber(radius * 1.25, 3.2, 4.7);

      setPdfFillColor(doc, side === "L" ? [230, 250, 244] : [232, 245, 255]);
      setPdfDrawColor(doc, sideColor);
      doc.setLineWidth(0.25);
      doc.circle(position.x, position.y, radius, "FD");
      doc.setFont("helvetica", "bold");
      doc.setFontSize(fontSize);
      setPdfTextColor(doc, sideColor);
      doc.text(textOrDash(size), position.x, position.y + fontSize * 0.11, { align: "center", baseline: "middle" });
      return;
    }

    if (type === "cyst") {
      const size = toFiniteNumber(structure.sizeMm) || toFiniteNumber(structure.size) || 8;
      const radius = clampPdfNumber(size * 0.3, 2.2, 4.3);

      setPdfFillColor(doc, [255, 246, 237]);
      doc.setDrawColor(255, 144, 66);
      doc.setLineWidth(0.3);
      if (typeof doc.setLineDashPattern === "function") {
        doc.setLineDashPattern([1.2, 0.9], 0);
      }
      doc.circle(position.x, position.y, radius, "FD");
      if (typeof doc.setLineDashPattern === "function") {
        doc.setLineDashPattern([], 0);
      }
      doc.setFont("helvetica", "bold");
      doc.setFontSize(3.7);
      doc.setTextColor(210, 105, 30);
      doc.text("CY", position.x, position.y, { align: "center", baseline: "middle" });
      return;
    }

    if (type === "ovulation") {
      const radius = 2.7;

      doc.setDrawColor(220, 70, 70);
      doc.setLineWidth(0.35);
      doc.circle(position.x, position.y, radius + 0.7, "S");
      doc.line(position.x - radius, position.y, position.x + radius, position.y);
      doc.line(position.x, position.y - radius, position.x, position.y + radius);
      doc.line(position.x - radius * 0.7, position.y - radius * 0.7, position.x + radius * 0.7, position.y + radius * 0.7);
      doc.line(position.x + radius * 0.7, position.y - radius * 0.7, position.x - radius * 0.7, position.y + radius * 0.7);
      return;
    }

    if (type === "corpus_luteum") {
      setPdfFillColor(doc, [255, 250, 225]);
      doc.setDrawColor(202, 150, 20);
      doc.setLineWidth(0.35);
      doc.circle(position.x, position.y, 3.4, "FD");
      doc.setFont("helvetica", "bold");
      doc.setFontSize(3.7);
      doc.setTextColor(150, 110, 12);
      doc.text("CL", position.x, position.y, { align: "center", baseline: "middle" });
    }
  }

  function drawPdfOvarySide(doc, visit, sideKey, side, label, x, y, width, height) {
    const sideColor = side === "L" ? [0, 154, 117] : [38, 128, 202];
    const rect = {
      x,
      y,
      width,
      height,
      centerX: x + width * 0.5,
      centerY: y + height * 0.57,
      radiusX: width * 0.39,
      radiusY: height * 0.29,
    };
    const structures = buildPdfStructuresForSide(visit, sideKey, side);

    doc.setFont("helvetica", "bold");
    doc.setFontSize(5.2);
    setPdfTextColor(doc, sideColor);
    doc.text(label, x + 1.8, y + 4.6);

    doc.setFont("helvetica", "normal");
    doc.setFontSize(3.6);
    PDF_SIDE_HOURS.forEach((hour) => {
      const angle = (hour / 12) * Math.PI * 2 - Math.PI / 2;
      const hourX = rect.centerX + rect.radiusX * 1.28 * Math.cos(angle);
      const hourY = rect.centerY + rect.radiusY * 1.25 * Math.sin(angle);
      doc.text(String(hour), hourX, hourY, { align: "center", baseline: "middle" });
    });

    setPdfFillColor(doc, side === "L" ? [238, 252, 247] : [238, 247, 255]);
    setPdfDrawColor(doc, sideColor);
    doc.setLineWidth(0.4);
    doc.ellipse(rect.centerX, rect.centerY, rect.radiusX, rect.radiusY, "FD");

    structures.forEach((structure, index) => {
      drawPdfStructure(doc, structure, side, index, rect);
    });
  }

  function buildPdfFilterSummary(filters) {
    const settings = filters || {};
    const sessions = app.state.workspace.sessions || [];
    const session = sessions.find((candidate) => candidate.id === settings.sessionId);
    const parts = [];

    parts.push(settings.sessionId && settings.sessionId !== "all" ? `Sessione: ${session ? session.name : settings.sessionId}` : "Tutte le sessioni");

    if (settings.farmName && settings.farmName !== "all") {
      parts.push(`Allevamento: ${settings.farmName}`);
    }

    if (settings.dateFrom || settings.dateTo) {
      parts.push(`Date: ${settings.dateFrom || "..."} - ${settings.dateTo || "..."}`);
    }

    if (settings.operatorName) {
      parts.push(`Operatore: ${settings.operatorName}`);
    }

    return parts.join(" | ");
  }

  function drawPdfReportHeader(doc, filters) {
    const margin = PDF_LAYOUT.margin;
    const pageWidth = getPdfPageWidth(doc);
    const y = margin;

    doc.setFont("helvetica", "bold");
    doc.setFontSize(14);
    doc.setTextColor(28, 44, 35);
    doc.text("Export immagini visite", margin, y + 2.5);

    doc.setFont("helvetica", "normal");
    doc.setFontSize(7.2);
    doc.setTextColor(82, 96, 87);
    doc.text(truncatePdfText(doc, buildPdfFilterSummary(filters), pageWidth - margin * 2), margin, y + 9.5);

    doc.setDrawColor(204, 214, 207);
    doc.setLineWidth(0.25);
    doc.line(margin, y + PDF_LAYOUT.reportHeaderHeight - 1, pageWidth - margin, y + PDF_LAYOUT.reportHeaderHeight - 1);

    return y + PDF_LAYOUT.reportHeaderHeight;
  }

  function drawPdfAnimalHeader(doc, group, animalIndex, y, continued) {
    const animal = group.animal || {};
    const margin = PDF_LAYOUT.margin;
    const pageWidth = getPdfPageWidth(doc);
    const width = pageWidth - margin * 2;
    const height = PDF_LAYOUT.animalHeaderHeight;
    const title = `${animalIndex}. ${getDisplayAnimalId(animal) || "Animale"}${continued ? " (continua)" : ""}`;
    const groupLabel = group.groupName ? `Gruppo: ${group.groupName} | ` : "";
    const metaLine1 =
      `${groupLabel}Allevamento: ${textOrDash(animal.farmName)} | Sessione: ${textOrDash(animal.sessionName)} | ` +
      `Specie: ${humanizePdfEnum("speciesLabels", animal.species, "Specie")} | Razza: ${textOrDash(animal.breed)}`;
    const metaLine2 =
      `Nascita: ${formatPdfDateOnly(animal.birthDate)} | Ultimo parto: ${formatPdfDateOnly(animal.lastParturitionDate)} | ` +
      `BCS: ${textOrDash(animal.bodyConditionScore)} | Parita: ${textOrDash(animal.parity)} | Visite esportate: ${group.visits.length}`;

    setPdfFillColor(doc, [247, 250, 247]);
    doc.setDrawColor(204, 214, 207);
    doc.setLineWidth(0.25);
    doc.roundedRect(margin, y, width, height, 2, 2, "FD");

    doc.setFont("helvetica", "bold");
    doc.setFontSize(10.2);
    doc.setTextColor(28, 44, 35);
    doc.text(truncatePdfText(doc, title, width - 8), margin + 4, y + 7);

    doc.setFont("helvetica", "normal");
    doc.setFontSize(6.6);
    doc.setTextColor(72, 86, 77);
    doc.text(truncatePdfText(doc, metaLine1, width - 8), margin + 4, y + 14);
    doc.text(truncatePdfText(doc, metaLine2, width - 8), margin + 4, y + 20);

    return y + height + 4;
  }

  function drawPdfVisitCard(doc, record, x, y, width, height) {
    const visit = record.rawVisit || {};
    const purpose = humanizePdfEnum("visitPurposeLabels", record.visitPurpose || visit.visitPurpose, "Ecografia");
    const program = humanizePdfEnum("programTypeLabels", record.programType || (visit.protocolContext && visit.protocolContext.programType), "Programma n.d.");
    const protocolName = record.protocolName || (visit.protocolContext && visit.protocolContext.protocolName) || "";
    const operator = record.operatorName || visit.operatorName || "-";
    const corpusLuteumCount = (record.corpusLuteumAreas || []).length;
    const visitBcs = visit.bodyConditionScore !== null && visit.bodyConditionScore !== undefined ? visit.bodyConditionScore : record.animalBodyConditionScore;
    const title = formatPdfDateTime(visit.visitAt);
    const metaLine = `${purpose} | ${program}${protocolName ? ` | ${protocolName}` : ""}`;
    const totalsLine =
      `F tot ${record.totalFollicles || 0} | piccoli ${record.smallFollicles || 0} | medi ${record.mediumFollicles || 0} | grandi ${record.largeFollicles || 0}`;
    const clinicalLine = `CL ${corpusLuteumCount || 0} | OV ${record.ovulationCount || 0} | DPP ${textOrDash(record.postPartumDays)} | BCS ${textOrDash(visitBcs)}`;
    const summaryLine = `SX ${record.leftSummary || "/"} | DX ${record.rightSummary || "/"}`;
    const ovaryY = y + 18;
    const ovaryWidth = (width - 12) / 2;
    const ovaryHeight = 32;

    setPdfFillColor(doc, [252, 253, 251]);
    doc.setDrawColor(204, 214, 207);
    doc.setLineWidth(0.25);
    doc.roundedRect(x, y, width, height, 2, 2, "FD");

    setPdfFillColor(doc, [236, 246, 241]);
    doc.rect(x, y, width, 13, "F");

    doc.setFont("helvetica", "bold");
    doc.setFontSize(7.3);
    doc.setTextColor(28, 44, 35);
    doc.text(truncatePdfText(doc, title, width - 6), x + 3, y + 5.2);

    doc.setFont("helvetica", "normal");
    doc.setFontSize(5.3);
    doc.setTextColor(80, 92, 84);
    doc.text(truncatePdfText(doc, `Operatore: ${operator}`, width - 6), x + 3, y + 10.3);
    doc.text(truncatePdfText(doc, metaLine, width - 6), x + 3, y + 16.1);

    drawPdfOvarySide(doc, visit, "left", "L", "SX", x + 3, ovaryY, ovaryWidth, ovaryHeight);
    drawPdfOvarySide(doc, visit, "right", "R", "DX", x + 8 + ovaryWidth, ovaryY, ovaryWidth, ovaryHeight);

    doc.setFont("helvetica", "normal");
    doc.setFontSize(5.1);
    doc.setTextColor(62, 76, 68);
    doc.text(truncatePdfText(doc, totalsLine, width - 6), x + 3, y + height - 11.3);
    doc.text(truncatePdfText(doc, clinicalLine, width - 6), x + 3, y + height - 6.8);
    doc.text(truncatePdfText(doc, summaryLine, width - 6), x + 3, y + height - 2.5);
  }

  function addPdfFooters(doc) {
    const pageCount = doc.internal.getNumberOfPages();
    const margin = PDF_LAYOUT.margin;
    const pageWidth = getPdfPageWidth(doc);
    const pageHeight = getPdfPageHeight(doc);

    for (let pageNumber = 1; pageNumber <= pageCount; pageNumber += 1) {
      doc.setPage(pageNumber);
      doc.setFont("helvetica", "normal");
      doc.setFontSize(6.4);
      doc.setTextColor(110, 122, 113);
      doc.text(`Embryosardegna | pagina ${pageNumber}/${pageCount}`, pageWidth - margin, pageHeight - 4.5, {
        align: "right",
      });
    }
  }

  function buildVisitImagesPdf(groups, filters) {
    const JsPdfCtor = window.jspdf.jsPDF;
    const doc = new JsPdfCtor({
      orientation: "landscape",
      unit: "mm",
      format: "a4",
      compress: true,
    });
    const margin = PDF_LAYOUT.margin;
    const pageWidth = getPdfPageWidth(doc);
    const pageHeight = getPdfPageHeight(doc);
    const contentBottom = pageHeight - margin - PDF_LAYOUT.footerHeight;
    const cardWidth = (pageWidth - margin * 2 - PDF_LAYOUT.cardGapX * (PDF_LAYOUT.cardsPerRow - 1)) / PDF_LAYOUT.cardsPerRow;
    let cursorY = drawPdfReportHeader(doc, filters);

    if (!groups.length) {
      doc.setFont("helvetica", "bold");
      doc.setFontSize(11);
      doc.setTextColor(50, 64, 55);
      doc.text("Nessuna visita trovata con i filtri selezionati.", margin, cursorY + 12);
      addPdfFooters(doc);
      return doc;
    }

    for (let groupIndex = 0; groupIndex < groups.length; groupIndex += 1) {
      const group = groups[groupIndex];

      if (cursorY + PDF_LAYOUT.animalHeaderHeight + PDF_LAYOUT.visitCardHeight > contentBottom) {
        doc.addPage();
        cursorY = drawPdfReportHeader(doc, filters);
      }

      cursorY = drawPdfAnimalHeader(doc, group, groupIndex + 1, cursorY, false);

      for (let visitIndex = 0; visitIndex < group.visits.length; visitIndex += PDF_LAYOUT.cardsPerRow) {
        if (cursorY + PDF_LAYOUT.visitCardHeight > contentBottom) {
          doc.addPage();
          cursorY = drawPdfReportHeader(doc, filters);
          cursorY = drawPdfAnimalHeader(doc, group, groupIndex + 1, cursorY, true);
        }

        const rowVisits = group.visits.slice(visitIndex, visitIndex + PDF_LAYOUT.cardsPerRow);

        rowVisits.forEach((record, columnIndex) => {
          const x = margin + columnIndex * (cardWidth + PDF_LAYOUT.cardGapX);
          drawPdfVisitCard(doc, record, x, cursorY, cardWidth, PDF_LAYOUT.visitCardHeight);
        });

        cursorY += PDF_LAYOUT.visitCardHeight + PDF_LAYOUT.cardGapY;
      }

      cursorY += 2;
    }

    addPdfFooters(doc);
    return doc;
  }

  function assertExcelJsAvailable() {
    return window.ExcelJS && typeof window.ExcelJS.Workbook === "function";
  }

  function assertJsPdfAvailable() {
    return window.jspdf && typeof window.jspdf.jsPDF === "function";
  }

  app.exporter = {
    init() {
      app.dom.refs.exportBtn.addEventListener("click", () => {
        this.exportWorkbook().catch((error) => {
          console.error(error);
          app.ui.toast("Errore durante l'export Excel", "warn");
        });
      });

      if (app.dom.refs.exportVisitImagesBtn) {
        app.dom.refs.exportVisitImagesBtn.addEventListener("click", () => {
          this.exportVisitImagesPdf().catch((error) => {
            console.error(error);
            app.ui.toast("Errore durante l'export immagini visite", "warn");
          });
        });
      }
    },

    refreshFilters() {
      const refs = app.dom.refs;
      const sessions = app.state.workspace.sessions || [];
      const allAnimals = app.state.workspace.allAnimals || app.state.workspace.animals || [];
      const activeSessionId = app.state.context.activeSessionId || app.domain.modelUtils.UNASSIGNED_SESSION_ID;
      const currentSessionValue = refs.exportSessionInput.value || activeSessionId;
      const currentFarmValue = refs.exportFarmInput.value || "all";
      const sessionOptions =
        '<option value="all">Tutte le sessioni</option>' +
        sessions
          .map((session) => {
            const label = `${session.name}${session.code ? ` | ${session.code}` : ""}`;
            return `<option value="${escapeHtml(session.id)}">${escapeHtml(label)}</option>`;
          })
          .join("");
      const farmNames = Array.from(
        new Set(
          allAnimals
            .map((animal) => animal.farmName || "")
            .filter(Boolean)
            .sort((left, right) => left.localeCompare(right, "it"))
        )
      );
      const farmOptions =
        '<option value="all">Tutti gli allevamenti</option>' +
        farmNames.map((farmName) => `<option value="${escapeHtml(farmName)}">${escapeHtml(farmName)}</option>`).join("");

      refs.exportSessionInput.innerHTML = sessionOptions;
      refs.exportFarmInput.innerHTML = farmOptions;

      refs.exportSessionInput.value = sessions.some((session) => session.id === currentSessionValue) || currentSessionValue === "all" ? currentSessionValue : activeSessionId;
      refs.exportFarmInput.value = farmNames.indexOf(currentFarmValue) >= 0 ? currentFarmValue : "all";
    },

    async exportWorkbook() {
      if (!assertExcelJsAvailable()) {
        app.ui.toast("Libreria Excel non disponibile nella pagina", "warn");
        return;
      }

      const filters = buildExportFiltersFromDom();
      const fileName = buildSuggestedFileName(filters);

      const includeGroup = Boolean(app.sessionGroups);
      const includeUnvisited = includeGroup && !filters.dateFrom && !filters.dateTo && !filters.operatorName;
      const groups = await collectExportGroups(filters, { includeGroup, includeUnvisited });
      const exportLayout = buildExportLayout(groups, includeGroup);
      const workbook = new window.ExcelJS.Workbook();
      const worksheet = workbook.addWorksheet("Follicoli");
      let rowNumber = 3;

      workbook.creator = "Embryosardegna";
      workbook.created = new Date();
      workbook.modified = new Date();
      workbook.calcProperties.fullCalcOnLoad = true;

      writeHeaderRows(worksheet, exportLayout);

      for (let animalIndex = 0; animalIndex < groups.length; animalIndex += 1) {
        const group = groups[animalIndex];

        if (!group.visits.length) {
          writeDataRow(worksheet, rowNumber, { ...buildAnimalExportRecord(group.animal), groupName: group.groupName }, animalIndex + 1, true, exportLayout);
          if (includeGroup) styleClinicalRow(worksheet, rowNumber, {}, true);
          rowNumber += 1;
        }
        for (let visitIndex = 0; visitIndex < group.visits.length; visitIndex += 1) {
          writeDataRow(worksheet, rowNumber, group.visits[visitIndex], animalIndex + 1, includeGroup || visitIndex === 0, exportLayout);
          if (includeGroup) styleClinicalRow(worksheet, rowNumber, group.visits[visitIndex], visitIndex === 0);
          rowNumber += 1;
        }

        if (!includeGroup) {
          writeSeparatorRow(worksheet, rowNumber, exportLayout);
          rowNumber += 1;
        }
      }

      if (!groups.length) {
        writeSeparatorRow(worksheet, rowNumber, exportLayout);
      }
      if (includeGroup && groups.length) {
        worksheet.autoFilter = `A2:${exportLayout.cystColumn}${rowNumber - 1}`;
      }

      const buffer = await workbook.xlsx.writeBuffer();
      const saved = await saveWorkbookBuffer(buffer, fileName);

      if (!saved) {
        app.ui.toast("Export annullato");
        return;
      }

      app.ui.toast(groups.length ? "Excel esportato" : "Excel esportato: template vuoto");
    },

    async exportVisitImagesPdf() {
      if (!assertJsPdfAvailable()) {
        app.ui.toast("Libreria PDF non disponibile nella pagina", "warn");
        return;
      }

      const filters = buildExportFiltersFromDom();
      const fileName = buildSuggestedVisitImagesFileName(filters);
      const groups = await collectExportGroups(filters, { includeGroup: Boolean(app.sessionGroups) });
      const pdf = buildVisitImagesPdf(groups, filters);
      const buffer = pdf.output("arraybuffer");
      const saved = await savePdfBuffer(buffer, fileName);

      if (!saved) {
        app.ui.toast("Export annullato");
        return;
      }

      app.ui.toast(groups.length ? "PDF immagini visite esportato" : "PDF esportato: nessuna visita trovata");
    },
  };
})();
