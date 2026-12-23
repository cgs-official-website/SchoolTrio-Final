export const SEED_IDS = {
  schoolId: '50000000-0000-4000-8000-000000000001',
  year2627Id: '50000000-0000-4000-8000-000000000010',
  classes: {
    g1: '50000000-0000-4000-8000-000000000101',
    g2: '50000000-0000-4000-8000-000000000102',
    g5: '50000000-0000-4000-8000-000000000105'
  },
  sections: {
    g1A: '50000000-0000-4000-8000-000000000201',
    g1B: '50000000-0000-4000-8000-000000000202',
    g2A: '50000000-0000-4000-8000-000000000203',
    g5A: '50000000-0000-4000-8000-000000000204'
  },
  feeCategories: {
    tuition: '50000000-0000-4000-8000-000000000301',
    lab: '50000000-0000-4000-8000-000000000302',
    transport: '50000000-0000-4000-8000-000000000303',
    library: '50000000-0000-4000-8000-000000000304'
  },
  concessionCategories: {
    merit: '50000000-0000-4000-8000-000000000401',
    sibling: '50000000-0000-4000-8000-000000000402'
  },
  periods: {
    term1: '50000000-0000-4000-8000-000000000501',
    term2: '50000000-0000-4000-8000-000000000502'
  },
  dates: {
    day1: '2026-10-10',
    day2: '2026-10-11',
    due1: '2026-07-10',
    due2: '2026-11-10',
    asOn: '2026-10-15'
  }
};

const uuidN = (group, n) => `50000000-0000-4000-${group}-${String(n).padStart(12, '0')}`;

export function createSeededReportState() {
  const { schoolId, year2627Id, classes, sections, feeCategories, concessionCategories, periods, dates } = SEED_IDS;

  const schools = [
    {
      id: schoolId,
      name: 'Golden Valley Public School',
      address: '10 Anna Salai, Chennai',
      phone: '044-28001234',
      timezone: 'Asia/Kolkata'
    }
  ];

  const schoolSettings = [
    {
      schoolId,
      category: 'academicConfig',
      data: { yearScopingEnabled: true, currentYear: '2026-2027' }
    }
  ];

  const academicYears = [
    {
      id: year2627Id,
      schoolId,
      label: '2026-2027',
      startDate: '2026-06-01',
      endDate: '2027-04-30',
      status: 'ACTIVE',
      isCurrent: true
    }
  ];

  const classList = [
    { id: classes.g1, schoolId, name: 'Grade 1', gradeLevel: 1, category: { name: 'Primary' } },
    { id: classes.g2, schoolId, name: 'Grade 2', gradeLevel: 2, category: { name: 'Primary' } },
    { id: classes.g5, schoolId, name: 'Grade 5', gradeLevel: 5, category: { name: 'Primary' } }
  ];

  const sectionList = [
    { id: sections.g1A, schoolId, classId: classes.g1, name: 'A' },
    { id: sections.g1B, schoolId, classId: classes.g1, name: 'B' },
    { id: sections.g2A, schoolId, classId: classes.g2, name: 'A' },
    { id: sections.g5A, schoolId, classId: classes.g5, name: 'A' }
  ];

  const feeCategoryList = [
    { id: feeCategories.tuition, schoolId, name: 'Tuition Fee', categoryType: 'Normal', paymentOrder: 1 },
    { id: feeCategories.lab, schoolId, name: 'Lab Fee', categoryType: 'Normal', paymentOrder: 2 },
    { id: feeCategories.transport, schoolId, name: 'Transport Fee', categoryType: 'Bus', paymentOrder: 3 },
    { id: feeCategories.library, schoolId, name: 'Library Fee', categoryType: 'Normal', paymentOrder: 4 }
  ];

  const concessionCategoryList = [
    { id: concessionCategories.merit, schoolId, name: 'Merit Scholarship' },
    { id: concessionCategories.sibling, schoolId, name: 'Sibling Discount' }
  ];

  const periodList = [
    { id: periods.term1, schoolId, academicYearId: year2627Id, name: 'Term I', dueDate: dates.due1, displayOrder: 1 },
    { id: periods.term2, schoolId, academicYearId: year2627Id, name: 'Term II', dueDate: dates.due2, displayOrder: 2 }
  ];

  const feeStructures = [
    {
      id: uuidN('9001', 1),
      schoolId,
      academicYearId: year2627Id,
      feeCategoryId: feeCategories.tuition,
      collectionPeriodId: periods.term1,
      classId: classes.g1,
      name: 'Tuition Fee Term I',
      amount: 10000,
      dueDate: dates.due1,
      customData: null
    },
    {
      id: uuidN('9001', 2),
      schoolId,
      academicYearId: year2627Id,
      feeCategoryId: feeCategories.lab,
      collectionPeriodId: periods.term2,
      classId: classes.g2,
      name: 'Lab Fee Term II',
      amount: 3000,
      dueDate: dates.due2,
      customData: null
    },
    {
      id: uuidN('9001', 3),
      schoolId,
      academicYearId: year2627Id,
      feeCategoryId: feeCategories.transport,
      collectionPeriodId: periods.term1,
      classId: null,
      name: 'Transport Route Fee',
      amount: 2500,
      dueDate: dates.due1,
      customData: { source: 'TRANSPORT' }
    },
    {
      id: uuidN('9001', 4),
      schoolId,
      academicYearId: year2627Id,
      feeCategoryId: feeCategories.library,
      collectionPeriodId: periods.term2,
      classId: classes.g5,
      name: 'Library Fee',
      amount: 1500,
      dueDate: dates.due2,
      customData: null
    }
  ];

  const routes = [
    { id: uuidN('9002', 1), schoolId, name: 'Route North', routeNumber: 'R-01', vehicle: { registrationNumber: 'TN01AB1001', model: 'Ashok Leyland', customData: { vehicleName: 'Bus Alpha' } } },
    { id: uuidN('9002', 2), schoolId, name: 'Route South', routeNumber: 'R-02', vehicle: { registrationNumber: 'TN01AB1002', model: 'Tata Starbus', customData: { vehicleName: 'Bus Beta' } } }
  ];
  const busStops = [
    { id: uuidN('9003', 1), schoolId, stopName: 'Adyar Signal', slabName: 'Zone A' },
    { id: uuidN('9003', 2), schoolId, stopName: 'Velachery Gate', slabName: 'Zone B' }
  ];

  const classSeq = [
    { classId: classes.g1, sectionId: sections.g1A },
    { classId: classes.g1, sectionId: sections.g1B },
    { classId: classes.g2, sectionId: sections.g2A },
    { classId: classes.g5, sectionId: sections.g5A }
  ];

  const firstNames = ['Aarav', 'Bhavya', 'Charan', 'Divya', 'Eshan', 'Farah', 'Gautam', 'Harini', 'Ishaan', 'Janani', 'Karthik', 'Lavanya', 'Manoj', 'Nithya'];
  const students = firstNames.map((fn, idx) => {
    const cs = classSeq[idx % classSeq.length];
    const onBus = idx < 6;
    const r = onBus ? routes[idx % 2] : null;
    const bs = onBus ? busStops[idx % 2] : null;
    return {
      id: uuidN('9100', idx + 1),
      schoolId,
      admissionNumber: `GV${String(101 + idx).padStart(3, '0')}`,
      firstName: fn,
      lastName: `S${idx + 1}`,
      gender: idx % 2 === 0 ? 'Male' : 'Female',
      bloodGroup: idx % 2 === 0 ? 'O+' : 'A+',
      status: 'Active',
      classId: cs.classId,
      sectionId: cs.sectionId,
      transportRouteId: r?.id || null,
      busStopId: bs?.id || null,
      customData: { studentCategory: idx % 3 === 0 ? 'New Student' : 'Regular', fatherName: `Father ${fn}`, mobile: `98000000${String(10 + idx)}` }
    };
  });

  const enrollments = students.map((st, idx) => ({
    id: uuidN('9200', idx + 1),
    schoolId,
    academicYearId: year2627Id,
    studentId: st.id,
    classId: st.classId,
    sectionId: st.sectionId,
    rollNumber: String(idx + 1),
    status: 'ACTIVE',
    isDraft: false,
    createdAt: new Date('2026-06-05T08:00:00Z')
  }));

  const parentStudentLinks = students.flatMap((st, idx) => [
    {
      id: uuidN('9300', idx * 2 + 1),
      schoolId,
      studentId: st.id,
      relationship: 'Father',
      createdAt: new Date('2026-06-01T08:00:00Z'),
      parent: { name: `Father ${st.firstName}`, phone: `98000000${String(10 + idx)}`, address: `${idx + 1} Park Road, Chennai` }
    },
    {
      id: uuidN('9300', idx * 2 + 2),
      schoolId,
      studentId: st.id,
      relationship: 'Mother',
      createdAt: new Date('2026-06-01T08:05:00Z'),
      parent: { name: `Mother ${st.firstName}`, phone: `97000000${String(10 + idx)}`, address: `${idx + 1} Park Road, Chennai` }
    }
  ]);

  const payModes = ['Cash', 'UPI', 'Cheque', 'Card', 'Bank Transfer'];
  const invoices = [];

  // Paid tuition & lab & transport invoices across 14 students on day1 (10 rows) and day2 (4 rows)
  students.forEach((st, idx) => {
    const mode = payModes[idx % payModes.length];
    const paidDay = idx < 11 ? dates.day1 : dates.day2;
    const paidAt = new Date(`${paidDay}T09:${String(10 + idx).padStart(2, '0')}:00.000+05:30`);
    invoices.push({
      id: uuidN('9400', idx * 4 + 1),
      schoolId,
      studentId: st.id,
      feeStructureId: feeStructures[0].id,
      collectionPeriodId: periods.term1,
      academicYearId: year2627Id,
      carriedFromInvoiceId: null,
      carryForwardBatchId: null,
      feeName: 'Tuition Fee Term I',
      amount: 10000,
      dueDate: dates.due1,
      status: 'Paid',
      paidAt,
      paymentMode: mode,
      transactionReference: mode === 'Cash' ? null : `TXN-${1000 + idx}`,
      receiptNumber: `REC-2026-${String(idx + 1).padStart(3, '0')}`,
      customData: null,
      createdAt: new Date('2026-06-15T10:00:00Z'),
      updatedAt: paidAt
    });

    // Pending Term II fee for all students
    invoices.push({
      id: uuidN('9400', idx * 4 + 2),
      schoolId,
      studentId: st.id,
      feeStructureId: feeStructures[1].id,
      collectionPeriodId: periods.term2,
      academicYearId: year2627Id,
      carriedFromInvoiceId: null,
      carryForwardBatchId: null,
      feeName: 'Lab Fee Term II',
      amount: 3000,
      dueDate: dates.due2,
      status: 'Pending',
      paidAt: null,
      paymentMode: null,
      transactionReference: null,
      receiptNumber: null,
      customData: null,
      createdAt: new Date('2026-06-16T10:00:00Z'),
      updatedAt: new Date('2026-06-16T10:00:00Z')
    });

    // Transport bus fee for first 6 students (half paid, half pending)
    if (idx < 6) {
      const busPaid = idx < 3;
      const busPaidAt = busPaid ? new Date(`${dates.day1}T11:0${idx}:00.000+05:30`) : null;
      invoices.push({
        id: uuidN('9400', idx * 4 + 3),
        schoolId,
        studentId: st.id,
        feeStructureId: feeStructures[2].id,
        collectionPeriodId: periods.term1,
        academicYearId: year2627Id,
        carriedFromInvoiceId: null,
        carryForwardBatchId: null,
        feeName: 'Transport Route Fee',
        amount: 2500,
        dueDate: dates.due1,
        status: busPaid ? 'Paid' : 'Pending',
        paidAt: busPaidAt,
        paymentMode: busPaid ? 'UPI' : null,
        transactionReference: busPaid ? `BUS-${idx}` : null,
        receiptNumber: busPaid ? `REC-BUS-${idx + 1}` : null,
        customData: null,
        createdAt: new Date('2026-06-17T10:00:00Z'),
        updatedAt: busPaidAt || new Date('2026-06-17T10:00:00Z')
      });
    }
  });

  // One deleted pending fee -> Cancelled invoice + FeeDeletion
  const deletedInvId = uuidN('9400', 999);
  invoices.push({
    id: deletedInvId,
    schoolId,
    studentId: students[0].id,
    feeStructureId: feeStructures[3].id,
    collectionPeriodId: periods.term2,
    academicYearId: year2627Id,
    carriedFromInvoiceId: null,
    carryForwardBatchId: null,
    feeName: 'Library Fee',
    amount: 1500,
    dueDate: dates.due2,
    status: 'Cancelled',
    paidAt: null,
    paymentMode: null,
    transactionReference: null,
    receiptNumber: null,
    customData: null,
    createdAt: new Date('2026-06-18T10:00:00Z'),
    updatedAt: new Date('2026-06-20T10:00:00Z')
  });

  const feeDeletions = [
    {
      id: uuidN('9500', 1),
      schoolId,
      invoiceId: deletedInvId,
      studentId: students[0].id,
      feeName: 'Library Fee',
      amount: 1500,
      concessionAmount: 0,
      dueDate: dates.due2,
      reason: 'Student exempt from library',
      deletedByName: 'Admin User',
      createdAt: new Date('2026-06-20T10:00:00Z')
    }
  ];

  // 12 active concessions across 12 students (supports multi-page limit=5 across 3 pages)
  const feeConcessions = students.slice(0, 12).map((st, idx) => {
    const inv = invoices.find((i) => i.studentId === st.id && i.feeStructureId === feeStructures[0].id);
    const isPct = idx % 2 === 0;
    return {
      id: uuidN('9600', idx + 1),
      schoolId,
      invoiceId: inv.id,
      studentId: st.id,
      concessionCategoryId: idx % 2 === 0 ? concessionCategories.merit : concessionCategories.sibling,
      valueType: isPct ? 'PERCENTAGE' : 'AMOUNT',
      value: isPct ? 10 : 500,
      amount: isPct ? 1000 : 500,
      description: idx % 2 === 0 ? 'Merit Topper' : 'Second child concession',
      status: 'Active',
      createdAt: new Date(`${idx < 8 ? dates.day1 : dates.day2}T08:${String(10 + idx).padStart(2, '0')}:00.000+05:30`)
    };
  });

  // 7 fee cancellations (receipt cancellations, multi-page for limit=5) across first 7 students
  const feeCancellations = students.slice(0, 7).map((st, idx) => {
    const inv = invoices.find((i) => i.studentId === st.id && i.feeStructureId === feeStructures[3].id) || invoices[idx * 2];
    const mode = idx % 2 === 0 ? 'Cash' : 'UPI';
    return {
      id: uuidN('9700', idx + 1),
      schoolId,
      invoiceId: inv.id,
      studentId: st.id,
      feeName: 'Library Fee',
      amount: 1500,
      receiptNumber: `REC-CAN-${String(idx + 1).padStart(2, '0')}`,
      paymentMode: mode,
      paidAt: new Date(`${dates.day1}T10:00:00.000+05:30`),
      description: 'Receipt entry mistake',
      cancelledByName: 'Accountant',
      createdAt: new Date(`${idx < 5 ? dates.day1 : dates.day2}T14:${String(10 + idx).padStart(2, '0')}:00.000+05:30`)
    };
  });

  return {
    schools,
    schoolSettings,
    academicYears,
    classes: classList,
    sections: sectionList,
    feeCategories: feeCategoryList,
    concessionCategories: concessionCategoryList,
    feeCollectionPeriods: periodList,
    feeStructures,
    transportRoutes: routes,
    busStops,
    students,
    enrollments,
    parentStudentLinks,
    invoices,
    feeDeletions,
    feeConcessions,
    feeCancellations,
    feeWriteOffs: []
  };
}

/**
 * Builds an in-memory Prisma client clone backed by a seeded state object,
 * implementing nested relation hydration, filtering, sorting, pagination, distinct, aggregate, and groupBy.
 */
export function buildPrismaMock(state) {
  const hydrateClass = (cls) => (cls ? { ...cls } : null);
  const hydrateSection = (sec) => (sec ? { ...sec } : null);

  const hydrateStudent = (st) => {
    if (!st) return null;
    const cls = state.classes.find((c) => c.id === st.classId) || null;
    const sec = state.sections.find((s) => s.id === st.sectionId) || null;
    const route = state.transportRoutes.find((r) => r.id === st.transportRouteId) || null;
    const stop = state.busStops.find((b) => b.id === st.busStopId) || null;
    const parents = state.parentStudentLinks.filter((p) => p.schoolId === st.schoolId && p.studentId === st.id);
    const enrollments = state.enrollments
      .filter((e) => e.schoolId === st.schoolId && e.studentId === st.id)
      .map((e) => ({
        ...e,
        class: hydrateClass(state.classes.find((c) => c.id === e.classId) || null),
        section: hydrateSection(state.sections.find((s) => s.id === e.sectionId) || null),
        academicYear: state.academicYears.find((y) => y.id === e.academicYearId) || null
      }));
    return {
      ...st,
      class: hydrateClass(cls),
      section: hydrateSection(sec),
      transportRoute: route,
      busStop: stop,
      parents,
      academicYearEnrollments: enrollments
    };
  };

  const hydrateFeeStructure = (fs) => {
    if (!fs) return null;
    const cat = state.feeCategories.find((c) => c.id === fs.feeCategoryId) || null;
    const yr = state.academicYears.find((y) => y.id === fs.academicYearId) || null;
    return { ...fs, feeCategory: cat, academicYear: yr };
  };

  const hydrateInvoice = (inv) => {
    if (!inv) return null;
    const st = state.students.find((s) => s.id === inv.studentId) || null;
    const fs = state.feeStructures.find((f) => f.id === inv.feeStructureId) || null;
    const cp = state.feeCollectionPeriods.find((p) => p.id === inv.collectionPeriodId) || null;
    const yr = state.academicYears.find((y) => y.id === inv.academicYearId) || null;
    const concs = state.feeConcessions.filter((c) => c.schoolId === inv.schoolId && c.invoiceId === inv.id && c.status === 'Active');
    return {
      ...inv,
      student: hydrateStudent(st),
      feeStructure: hydrateFeeStructure(fs),
      collectionPeriod: cp,
      academicYear: yr,
      concessions: concs
    };
  };

  const hydrateConcession = (c) => {
    const inv = state.invoices.find((i) => i.id === c.invoiceId) || null;
    const st = state.students.find((s) => s.id === c.studentId) || null;
    const cc = state.concessionCategories.find((k) => k.id === c.concessionCategoryId) || null;
    return {
      ...c,
      concessionCategory: cc,
      invoice: hydrateInvoice(inv),
      student: hydrateStudent(st)
    };
  };

  const hydrateCancellation = (can) => {
    const inv = state.invoices.find((i) => i.id === can.invoiceId) || null;
    const st = state.students.find((s) => s.id === can.studentId) || null;
    return {
      ...can,
      invoice: hydrateInvoice(inv),
      student: hydrateStudent(st)
    };
  };

  const hydrateWriteOff = (wo) => {
    const inv = state.invoices.find((i) => i.id === wo.invoiceId) || null;
    const st = state.students.find((s) => s.id === wo.studentId) || null;
    const yr = state.academicYears.find((y) => y.id === wo.academicYearId) || null;
    return {
      ...wo,
      academicYear: yr,
      invoice: hydrateInvoice(inv),
      student: hydrateStudent(st)
    };
  };

  const matchScalar = (actual, cond) => {
    if (cond && typeof cond === 'object' && !Array.isArray(cond) && !(cond instanceof Date)) {
      if ('in' in cond && !cond.in.includes(actual)) return false;
      if ('not' in cond && (actual ?? null) === cond.not) return false;
      if ('gte' in cond && (actual === null || actual === undefined || actual < cond.gte)) return false;
      if ('lte' in cond && (actual === null || actual === undefined || actual > cond.lte)) return false;
      if ('lt' in cond && (actual === null || actual === undefined || actual >= cond.lt)) return false;
      if ('contains' in cond) {
        const hay = String(actual ?? '');
        const needle = String(cond.contains ?? '');
        if (cond.mode === 'insensitive' ? !hay.toLowerCase().includes(needle.toLowerCase()) : !hay.includes(needle)) return false;
      }
      if ('equals' in cond) {
        if (cond.mode === 'insensitive') {
          if (String(actual ?? '').toLowerCase() !== String(cond.equals ?? '').toLowerCase()) return false;
        } else if (actual !== cond.equals) return false;
      }
      if ('startsWith' in cond) {
        const hay = String(actual ?? '');
        const prefix = String(cond.startsWith ?? '');
        if (cond.mode === 'insensitive' ? !hay.toLowerCase().startsWith(prefix.toLowerCase()) : !hay.startsWith(prefix)) return false;
      }
      if ('path' in cond && 'equals' in cond) {
        let cur = actual;
        for (const k of cond.path) cur = cur && typeof cur === 'object' ? cur[k] : undefined;
        if (cur !== cond.equals) return false;
      }
      return true;
    }
    return actual === cond;
  };

  const matchObj = (obj, where = {}) => {
    if (!where || Object.keys(where).length === 0) return true;
    for (const [k, v] of Object.entries(where)) {
      if (k === 'AND') {
        if (!v.every((sub) => matchObj(obj, sub))) return false;
      } else if (k === 'OR') {
        if (!v.some((sub) => matchObj(obj, sub))) return false;
      } else if (k === 'some' || k === 'is') {
        // handled at parent key level
      } else if (v && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Date)) {
        if ('is' in v) {
          if (!obj[k] || !matchObj(obj[k], v.is)) return false;
        } else if ('some' in v) {
          if (!Array.isArray(obj[k]) || !obj[k].some((item) => matchObj(item, v.some))) return false;
        } else if (['in', 'not', 'gte', 'lte', 'lt', 'contains', 'equals', 'startsWith', 'path'].some((op) => op in v)) {
          if (!matchScalar(obj[k], v)) return false;
        } else {
          if (!obj[k] || !matchObj(obj[k], v)) return false;
        }
      } else if (obj?.[k] !== v) {
        return false;
      }
    }
    return true;
  };

  const getPathVal = (obj, spec) => {
    const entries = Object.entries(spec);
    if (!entries.length) return [null, 'asc'];
    const [k, v] = entries[0];
    if (v && typeof v === 'object') {
      const [sub, dir] = getPathVal(obj?.[k], v);
      return [sub, dir];
    }
    return [obj?.[k], v];
  };

  const sortRows = (rows, orderBy) => {
    if (!orderBy) return rows;
    const specs = Array.isArray(orderBy) ? orderBy : [orderBy];
    return [...rows].sort((a, b) => {
      for (const s of specs) {
        const [av, dir] = getPathVal(a, s);
        const [bv] = getPathVal(b, s);
        if (av === bv) continue;
        if (av === null || av === undefined) return dir === 'asc' ? -1 : 1;
        if (bv === null || bv === undefined) return dir === 'asc' ? 1 : -1;
        let cmp = 0;
        if (av instanceof Date || bv instanceof Date) cmp = new Date(av).getTime() - new Date(bv).getTime();
        else if (typeof av === 'number' && typeof bv === 'number') cmp = av - bv;
        else cmp = String(av).localeCompare(String(bv));
        if (cmp !== 0) return dir === 'desc' ? -cmp : cmp;
      }
      return 0;
    });
  };

  const applySelect = (obj, select) => {
    if (!obj || !select) return obj;
    const out = {};
    for (const [k, s] of Object.entries(select)) {
      if (!s) continue;
      if (s === true) {
        out[k] = obj[k];
      } else if (typeof s === 'object') {
        let val = obj[k];
        if (Array.isArray(val) && s.where) val = val.filter((item) => matchObj(item, s.where));
        if (Array.isArray(val) && s.orderBy) val = sortRows(val, s.orderBy);
        if (Array.isArray(val) && s.take) val = val.slice(0, s.take);
        if (s.select) {
          out[k] = Array.isArray(val) ? val.map((item) => applySelect(item, s.select)) : applySelect(val, s.select);
        } else {
          out[k] = val;
        }
      }
    }
    return out;
  };

  const runFindMany = (rows, { where, orderBy, skip = 0, take, distinct, select }) => {
    let out = rows.filter((r) => matchObj(r, where));
    if (distinct?.length) {
      const seen = new Set();
      out = out.filter((r) => {
        const k = distinct.map((d) => r[d]).join('|');
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      });
    }
    out = sortRows(out, orderBy);
    if (skip || take !== undefined) {
      out = out.slice(skip, take !== undefined ? skip + take : undefined);
    }
    return select ? out.map((r) => applySelect(r, select)) : out;
  };

  return {
    school: {
      findFirst: async ({ where, select }) => {
        const hit = state.schools.find((s) => matchObj(s, where)) || null;
        return select ? applySelect(hit, select) : hit;
      }
    },
    schoolSetting: {
      findFirst: async ({ where }) => state.schoolSettings.find((s) => matchObj(s, where)) || null
    },
    academicYear: {
      findMany: async ({ where, orderBy, select }) => runFindMany(state.academicYears, { where, orderBy, select }),
      findFirst: async ({ where, select }) => {
        const hit = state.academicYears.find((y) => matchObj(y, where)) || null;
        return select ? applySelect(hit, select) : hit;
      }
    },
    student: {
      findFirst: async ({ where, select }) => {
        const hydrated = state.students.map((st) => ({
          ...hydrateStudent(st),
          invoices: state.invoices.filter((i) => i.studentId === st.id).map(hydrateInvoice)
        }));
        const hit = hydrated.find((s) => matchObj(s, where)) || null;
        return select ? applySelect(hit, select) : hit;
      },
      findMany: async (args = {}) => {
        const hydrated = state.students.map((st) => ({
          ...hydrateStudent(st),
          invoices: state.invoices.filter((i) => i.studentId === st.id).map(hydrateInvoice)
        }));
        return runFindMany(hydrated, args);
      }
    },
    invoice: {
      count: async ({ where } = {}) => state.invoices.map(hydrateInvoice).filter((i) => matchObj(i, where)).length,
      findMany: async (args = {}) => runFindMany(state.invoices.map(hydrateInvoice), args),
      findFirst: async ({ where, select }) => {
        const hit = state.invoices.map(hydrateInvoice).find((i) => matchObj(i, where)) || null;
        return select ? applySelect(hit, select) : hit;
      },
      aggregate: async ({ where, _sum } = {}) => {
        const matching = state.invoices.map(hydrateInvoice).filter((i) => matchObj(i, where));
        const res = {};
        if (_sum) {
          res._sum = {};
          for (const f of Object.keys(_sum)) {
            res._sum[f] = matching.reduce((s, r) => s + Number(r[f] || 0), 0);
          }
        }
        return res;
      }
    },
    feeConcession: {
      count: async ({ where } = {}) => state.feeConcessions.map(hydrateConcession).filter((c) => matchObj(c, where)).length,
      findMany: async (args = {}) => runFindMany(state.feeConcessions.map(hydrateConcession), args),
      aggregate: async ({ where, _sum, _count } = {}) => {
        const matching = state.feeConcessions.map(hydrateConcession).filter((c) => matchObj(c, where));
        const res = {};
        if (_sum) {
          res._sum = {};
          for (const f of Object.keys(_sum)) {
            res._sum[f] = matching.reduce((s, r) => s + Number(r[f] || 0), 0);
          }
        }
        if (_count) res._count = { _all: matching.length };
        return res;
      },
      groupBy: async ({ by, where, _sum } = {}) => {
        const matching = state.feeConcessions.map(hydrateConcession).filter((c) => matchObj(c, where));
        const map = new Map();
        for (const r of matching) {
          const k = by.map((b) => r[b]).join('|');
          if (!map.has(k)) {
            const base = {};
            by.forEach((b) => { base[b] = r[b]; });
            map.set(k, { base, rows: [] });
          }
          map.get(k).rows.push(r);
        }
        return [...map.values()].map(({ base, rows }) => {
          const entry = { ...base };
          if (_sum) {
            entry._sum = {};
            for (const f of Object.keys(_sum)) entry._sum[f] = rows.reduce((s, r) => s + Number(r[f] || 0), 0);
          }
          return entry;
        });
      }
    },
    feeCancellation: {
      count: async ({ where } = {}) => state.feeCancellations.map(hydrateCancellation).filter((c) => matchObj(c, where)).length,
      findMany: async (args = {}) => runFindMany(state.feeCancellations.map(hydrateCancellation), args),
      aggregate: async ({ where, _sum, _count } = {}) => {
        const matching = state.feeCancellations.map(hydrateCancellation).filter((c) => matchObj(c, where));
        const res = {};
        if (_sum) {
          res._sum = {};
          for (const f of Object.keys(_sum)) res._sum[f] = matching.reduce((s, r) => s + Number(r[f] || 0), 0);
        }
        if (_count) res._count = { _all: matching.length };
        return res;
      }
    },
    parentStudentLink: {
      findMany: async (args = {}) => runFindMany(state.parentStudentLinks, args)
    },
    feeWriteOff: {
      findMany: async (args = {}) => runFindMany(state.feeWriteOffs.map(hydrateWriteOff), args),
      count: async ({ where } = {}) => state.feeWriteOffs.map(hydrateWriteOff).filter((r) => matchObj(r, where)).length,
      aggregate: async ({ where, _sum, _count } = {}) => {
        const matching = state.feeWriteOffs.map(hydrateWriteOff).filter((r) => matchObj(r, where));
        const res = {};
        if (_sum) {
          res._sum = {};
          for (const f of Object.keys(_sum)) res._sum[f] = matching.reduce((s, r) => s + Number(r[f] || 0), 0);
        }
        if (_count) res._count = { _all: matching.length };
        return res;
      }
    },
    feeStructure: {
      findMany: async (args = {}) => runFindMany(state.feeStructures.map(hydrateFeeStructure), args)
    },
    academicYearClass: {
      findMany: async () => []
    },
    academicYearSection: {
      findMany: async () => []
    },
    studentAcademicYearEnrollment: {
      findMany: async (args = {}) => {
        const hydrated = state.enrollments.map((e) => ({
          ...e,
          student: hydrateStudent(state.students.find((s) => s.id === e.studentId) || null),
          class: hydrateClass(state.classes.find((c) => c.id === e.classId) || null),
          section: hydrateSection(state.sections.find((s) => s.id === e.sectionId) || null),
          academicYear: state.academicYears.find((y) => y.id === e.academicYearId) || null
        }));
        return runFindMany(hydrated, args);
      }
    }
  };
}
