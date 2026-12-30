import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { useAuth } from '../../context/AuthContext';
import { listStudents } from '../../api/students';
import {
  listAssessments,
  createAssessment,
  getAssessmentGrades,
  bulkUpsertAssessmentGrades,
  deleteAssessmentGrade,
  clearAssessmentGrades,
  getMyAssessmentScope
} from '../../api/assessments';
import { publishReportCards } from '../../api/reportCards';
import { getReportCardTemplate } from '../../api/reportCardTemplates';
import { listExams } from '../../api/exams';
import { listSubjects } from '../../api/subjects';
import { useLiveDataRefresh } from '../../hooks/useLiveDataRefresh';
import usePermissions from '../../hooks/usePermissions';
import { notifyDataChanged } from '../../utils/liveData';
import { sortClassesAscending } from '../../utils/classSorting';
import { LuPlus as Plus, LuFileText as FileText, LuCircleCheck as CheckCircle2, LuSave as Save, LuX as X, LuBookOpen as BookOpen, LuGraduationCap as GraduationCap, LuPrinter as Printer, LuSend as Send, LuLock as Lock, LuPencil as Pencil, LuTrash2 as Trash2, LuRotateCcw as RotateCcw } from 'react-icons/lu';
import toast from 'react-hot-toast';
import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import { findLayoutRow } from '../../utils/reportLayout';
import { computeColumns, resolveColumns, resolveTotalConfig } from '../../utils/column-roles';
import { deleteAssessment } from '../../api/assessments';

const todayLocal = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

const isBeforeAssessmentDate = (date) => {
  if (!date) return false;
  return String(date).slice(0, 10) > todayLocal();
};

const getAssessmentCreatorName = (assessment) =>
  assessment?.createdByName ||
  assessment?.createdBy?.staffProfile?.name ||
  assessment?.createdBy?.email ||
  '';

export default function Grades() {
  const { userProfile } = useAuth();
  const { canCreate, canEdit, canDelete } = usePermissions();
  const hasDeletePermission = canDelete('exams'); // delete an assessment
  const [deletingId, setDeletingId] = useState(null);
  const [assessmentToDelete, setAssessmentToDelete] = useState(null);
  const hasCreatePermission = canCreate('exams'); // create a new assessment
  const hasEditPermission = canEdit('exams'); // enter / save / submit marks
  const schoolId = userProfile?.schoolId;

  const [scopeUnits, setScopeUnits] = useState([]);
  const [scopeLoading, setScopeLoading] = useState(true);
  const [allSubjects, setAllSubjects] = useState([]);
  const [reportTemplate, setReportTemplate] = useState(null);

  const availableUnits = scopeUnits;
  const [selectedUnitId, setSelectedUnitId] = useState(null);

  useEffect(() => {
    if (availableUnits.length === 0) return;
    if (!selectedUnitId || !availableUnits.some((u) => u.id === selectedUnitId)) {
      setSelectedUnitId((availableUnits.find((u) => u.canEnterMarks) || availableUnits[0]).id);
    }
  }, [availableUnits, selectedUnitId]);

  const selectedUnit = useMemo(
    () => availableUnits.find((u) => u.id === selectedUnitId) || null,
    [availableUnits, selectedUnitId]
  );
  const classId = selectedUnit?.classId || null;
  const sectionId = selectedUnit?.sectionId || null;
  const isClassTeacher = Boolean(selectedUnit?.isClassTeacher);
  const canEnterMarksInClass = Boolean(selectedUnit?.canEnterMarks);
  const subjectsForSelectedClass = useMemo(() => {
    const ids = selectedUnit?.teachingSubjectIds;
    return ids ? allSubjects.filter((s) => ids.includes(s.id)) : allSubjects;
  }, [selectedUnit, allSubjects]);

  const [students, setStudents] = useState([]);
  const [assessments, setAssessments] = useState([]);
  const [exams, setExams] = useState([]);
  const examsForSelectedClass = useMemo(
    () => exams.filter((e) =>
      (!e.classId || e.classId === classId) &&
      (!e.sectionId || e.sectionId === sectionId) &&
      e.status !== 'FINALIZED'
    ),
    [exams, classId, sectionId]
  );
  const [loading, setLoading] = useState(true);

  // Active Assessment State
  const [activeAssessment, setActiveAssessment] = useState(null);
  const [expanded, setExpanded] = useState(false); // full-screen mark entry
  useEffect(() => {
    if (!expanded) return undefined;
    const onKey = (e) => e.key === 'Escape' && setExpanded(false);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [expanded]);
  const [grades, setGrades] = useState({}); // { studentId: number | '' }
  const [componentGrades, setComponentGrades] = useState({}); // { studentId: { [componentKey]: number | '' } }
  const [absentMap, setAbsentMap] = useState({}); // { studentId: boolean }
  const [exemptMap, setExemptMap] = useState({}); // { studentId: boolean }
  const [remarksMap, setRemarksMap] = useState({});
  const [initialGrades, setInitialGrades] = useState({}); // Baseline for clear-grade delta detection
  const [loadedGradeStudentIds, setLoadedGradeStudentIds] = useState(() => new Set());
  const [savingGrades, setSavingGrades] = useState(false);
  const [submittingMarks, setSubmittingMarks] = useState(false);
  const [clearingMarks, setClearingMarks] = useState(false);
  const [confirmClearModal, setConfirmClearModal] = useState(false);
  const [editingSubmitted, setEditingSubmitted] = useState(false); // teacher clicked "Enable Editing" on a submitted assessment
  const activeAssessmentId = activeAssessment?.id;
  useEffect(() => {
    setEditingSubmitted(false);
    setConfirmClearModal(false);
  }, [activeAssessmentId]);
  const [loadingGrades, setLoadingGrades] = useState(false);
  const [successMsg, setSuccessMsg] = useState('');
  const selectedAssessmentIdRef = useRef(null);
  const currentClassIdRef = useRef(classId);
  const currentSectionIdRef = useRef(sectionId);
  const mountedRef = useRef(true);

  // Create Modal State
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [creating, setCreating] = useState(false);
  const [newAssessment, setNewAssessment] = useState({
    title: '',
    date: new Date().toISOString().split('T')[0],
    totalMarks: 100,
    examId: '',
    subjectId: ''
  });

  const [publishing, setPublishing] = useState(false);

  const fetchMetadata = useCallback(async () => {
    try {
      const [examsRes, scopeRes, subjectsRes] = await Promise.all([
        listExams({ limit: 100 }),
        getMyAssessmentScope(),
        listSubjects({ limit: 100 })
      ]);
      if (mountedRef.current) {
        setExams(examsRes?.data || []);
        setScopeUnits(scopeRes?.data?.units || []);
        if (subjectsRes?.data) {
          setAllSubjects(subjectsRes.data);
        } else if (Array.isArray(subjectsRes)) {
          setAllSubjects(subjectsRes);
        }
      }
    } catch (error) {
      console.error("Error fetching metadata for grades:", error);
    } finally {
      if (mountedRef.current) setScopeLoading(false);
    }
  }, []);

  const fetchExams = useCallback(async () => {
    try {
      const res = await listExams({ limit: 100 });
      if (mountedRef.current) {
        setExams(res?.data || []);
      }
    } catch (error) {
      console.error("Error fetching exams for teacher linking:", error);
    }
  }, []);

  const fetchAssessments = useCallback(async (targetClassId) => {
    try {
      const sec = currentSectionIdRef.current;
      const res = await listAssessments({ classId: targetClassId, ...(sec ? { sectionId: sec } : {}), limit: 100 });
      const items = (res?.data || []).filter((a) => !sec || !a.sectionId || a.sectionId === sec);
      if (mountedRef.current && currentClassIdRef.current === targetClassId) {
        setAssessments(items);
        setActiveAssessment(prev => {
          if (!prev) return null;
          const matching = items.find(a => a.id === prev.id);
          return matching ? { ...prev, ...matching } : prev;
        });
      }
    } catch (error) {
      if (mountedRef.current && currentClassIdRef.current === targetClassId) {
        console.error("Error fetching assessments:", error);
        toast.error("Failed to load assessments.");
      }
    } finally {
      if (mountedRef.current && currentClassIdRef.current === targetClassId) {
        setLoading(false);
      }
    }
  }, []);

  // Live data synchronization for exams, classes, subjects, and marks
  const handleLiveRefresh = useCallback(() => {
    fetchMetadata();
    if (classId) {
      fetchAssessments(classId);
    }
  }, [fetchMetadata, fetchAssessments, classId]);

  useLiveDataRefresh(handleLiveRefresh, [handleLiveRefresh], ['exams', 'marks', 'classes', 'subjects', 'staff']);

  useEffect(() => {
    mountedRef.current = true;
    currentClassIdRef.current = classId;
    currentSectionIdRef.current = sectionId;

    if (!schoolId) return;

    fetchMetadata();

    if (!classId) return;

    setActiveAssessment(null);
    setAssessments([]);
    setStudents([]);
    selectedAssessmentIdRef.current = null;

    setLoading(true);
    fetchAssessments(classId);

    const fetchStudentsData = async (targetClassId) => {
      try {
        const res = await listStudents({ classId: targetClassId, limit: 100 });
        if (!mountedRef.current || currentClassIdRef.current !== targetClassId) return;
        const studentsData = Array.isArray(res?.data) ? res.data : (Array.isArray(res) ? res : []);
        const sorted = [...studentsData]
          .filter((s) => !sectionId || !s.sectionId || s.sectionId === sectionId)
          .sort((a, b) => (a.firstName || '').localeCompare(b.firstName || ''));
        setStudents(sorted);
      } catch (err) {
        console.error('Error fetching students in Grades:', err);
        if (mountedRef.current && currentClassIdRef.current === targetClassId) {
          setStudents([]);
        }
      }
    };

    fetchStudentsData(classId);

    return () => {
      mountedRef.current = false;
    };
  }, [schoolId, selectedUnitId, classId, sectionId, fetchExams, fetchAssessments]);

  useEffect(() => {
    if (!activeAssessment?.id || !classId) return;
    let off = false;
    getReportCardTemplate('report_card', { classId, examId: activeAssessment.examId || undefined })
      .then((res) => {
        const c = res?.data?.config || res?.data;
        if (!off && c) setReportTemplate(c);
      })
      .catch(() => { });
    return () => { off = true; };
  }, [activeAssessment?.id, activeAssessment?.examId, classId]);

  const layoutRow = useMemo(
    () => findLayoutRow(reportTemplate, activeAssessment?.subjectId),
    [reportTemplate, activeAssessment?.subjectId]
  );
  const textMode = layoutRow?.type === 'text';
  const layoutCols = useMemo(
    () => (layoutRow?.type === 'subject' && reportTemplate?.tableLayout)
      ? resolveColumns(reportTemplate.tableLayout.columns)
      : null,
    [layoutRow, reportTemplate]
  );
  const totalCfg = useMemo(
    () => (layoutCols ? resolveTotalConfig(layoutCols, reportTemplate.tableLayout.totalConfig) : null),
    [layoutCols, reportTemplate]
  );
  const layoutMax = layoutCols ? computeColumns(layoutCols, {}, totalCfg).max : null;

  // Derive active assessment components from assessment or template config (only manual mark entry components)
  const activeComponents = useMemo(() => {
    let list = [];
    if (layoutRow?.type === 'text') return [];
    if (layoutCols) {
      return layoutCols
        .filter((c) => c.type === 'mark' || c.type === 'highest')
        .map((c) => ({
          key: c.key,
          label: c.label,
          type: c.type,
          maxMarks: Number(c.maxMarks) || layoutMax || Number(activeAssessment?.totalMarks) || 100
        }));
    }
    if (Array.isArray(activeAssessment?.components) && activeAssessment.components.length > 0) {
      list = activeAssessment.components;
    } else if (Array.isArray(reportTemplate?.assessmentComponents) && reportTemplate.assessmentComponents.length > 0) {
      list = reportTemplate.assessmentComponents;
    } else if (Array.isArray(reportTemplate?.grading?.columns) && reportTemplate.grading.columns.length > 0) {
      const parsed = [];
      reportTemplate.grading.columns.forEach((col, idx) => {
        if (idx === 0) return; // subject column
        const slashMatch = col.match(/(.+?)\s*[\/|\(]\s*(\d+)/);
        if (slashMatch) {
          parsed.push({
            key: slashMatch[1].trim().toLowerCase().replace(/[^a-z0-9]/g, '_'),
            label: slashMatch[1].trim(),
            maxMarks: Number(slashMatch[2]),
            type: 'mark'
          });
        }
      });
      list = parsed;
    }

    // Exclude any columns that are Total, Grade, Percentage, Rank, Remarks, or Calculated
    const filtered = list.filter(comp => {
      if (comp.isCalculated) return false;
      // "Max Marks" is informational only (shown in the header) - teachers never enter it
      if (comp.type === 'max' || (comp.key || '').toLowerCase() === 'maxmarks' || /^max(imum)?[\s_]*marks?$/i.test((comp.label || comp.name || '').trim())) return false;
      if (comp.type === 'calculated_total' || comp.type === 'grade' || comp.type === 'remarks') return false;
      const lower = (comp.label || comp.name || comp.key || '').toLowerCase();
      if (lower.startsWith('total') || lower === 'total' || lower.includes('total/') || lower.includes('total_') || lower.includes('aggregate')) return false;
      if (lower.startsWith('grade') || lower === 'grade' || lower.includes('grade/') || lower.includes('grade_')) return false;
      if (lower.includes('percentage') || lower.includes('percent') || lower.includes('rank') || lower.includes('remark')) return false;
      return true;
    });

    // The admin's Max Marks for this exam subject is the source of truth - never the template default.
    const assessmentTotal = Number(activeAssessment?.totalMarks);
    if (filtered.length > 0 && assessmentTotal > 0) {
      const templateSum = filtered.reduce((acc, c) => acc + (Number(c.maxMarks) || 0), 0);
      if (filtered.length === 1) {
        return [{ ...filtered[0], maxMarks: assessmentTotal }];
      }
      if (templateSum > 0 && templateSum !== assessmentTotal) {
        return filtered.map(c => ({
          ...c,
          maxMarks: Math.round(((Number(c.maxMarks) || 0) / templateSum) * assessmentTotal * 100) / 100
        }));
      }
    }
    return filtered;
  }, [activeAssessment, reportTemplate, layoutRow, layoutCols, layoutMax]);

  useEffect(() => {
    if (!layoutCols) return;
    const examMax = Number(activeAssessment?.totalMarks) || 0;
    setGrades((prev) => {
      const next = { ...prev };
      students.forEach((s) => {
        if (absentMap[s.id] || exemptMap[s.id]) return;
        const r = computeColumns(layoutCols, componentGrades[s.id] || {}, totalCfg);
        next[s.id] = r.obtained !== null && r.max && examMax
          ? Math.round((r.obtained / r.max) * examMax * 100) / 100
          : '';
      });
      return next;
    });
  }, [layoutCols, totalCfg, componentGrades, absentMap, exemptMap, students, activeAssessment?.totalMarks]);


  useEffect(() => {
    if (loadingGrades || layoutCols || textMode || activeComponents.length === 0) return;
    setGrades((prev) => {
      let changed = false;
      const next = { ...prev };
      students.forEach((s) => {
        if (absentMap[s.id] || exemptMap[s.id]) return;
        const comps = componentGrades[s.id];
        if (!comps || Object.keys(comps).length === 0) return;
        let sum = 0;
        let has = false;
        activeComponents.forEach((c) => {
          const v = comps[c.key];
          if (v !== '' && v !== undefined && v !== null && !isNaN(Number(v))) {
            sum += Number(v);
            has = true;
          }
        });
        const value = has ? Math.round(sum * 100) / 100 : '';
        if (next[s.id] !== value) {
          next[s.id] = value;
          changed = true;
        }
      });
      return changed ? next : prev;
    });
  }, [loadingGrades, layoutCols, textMode, activeComponents, componentGrades, absentMap, exemptMap, students]);

  // Handle auto-selecting the first assessment when data is ready
  useEffect(() => {
    if (!activeAssessment && assessments.length > 0 && students.length > 0) {
      handleSelectAssessment(assessments[0], students);
    }
  }, [assessments, students, activeAssessment]);

  const handleSelectAssessment = async (assessment, studentList = students) => {
    if (!assessment) return;
    setActiveAssessment(assessment);
    selectedAssessmentIdRef.current = assessment.id;
    setSuccessMsg('');

    // Pre-populate empty entries for all students while loading
    const defaultMap = {};
    const defaultAbsent = {};
    const defaultExempt = {};
    const defaultComponentMap = {};
    studentList.forEach(student => {
      defaultMap[student.id] = '';
      defaultAbsent[student.id] = false;
      defaultExempt[student.id] = false;
      defaultComponentMap[student.id] = {};
    });
    setGrades(defaultMap);
    setComponentGrades(defaultComponentMap);
    setAbsentMap(defaultAbsent);
    setExemptMap(defaultExempt);
    setRemarksMap({});
    setInitialGrades(defaultMap);
    setLoadedGradeStudentIds(new Set());

    if (!assessment.id) return;

    setLoadingGrades(true);
    try {
      const res = await getAssessmentGrades(assessment.id);

      // Guard against stale out-of-order responses
      if (selectedAssessmentIdRef.current !== assessment.id) {
        return;
      }

      const gradesList = res?.data || [];
      const loadedGrades = { ...defaultMap };
      const loadedRemarks = {};
      const loadedAbsent = { ...defaultAbsent };
      const loadedExempt = { ...defaultExempt };
      const loadedComponentGrades = { ...defaultComponentMap };

      gradesList.forEach(item => {
        if (item.studentId) {
          if (item.remarks)
            loadedRemarks[item.studentId] = item.remarks;
          if (item.isAbsent) {
            loadedAbsent[item.studentId] = true;
          }
          if (item.isExempt) {
            loadedExempt[item.studentId] = true;
          }
          if (item.marksObtained !== undefined && item.marksObtained !== null) {
            loadedGrades[item.studentId] = Number(item.marksObtained);
          }
          if (item.componentMarks && typeof item.componentMarks === 'object') {
            loadedComponentGrades[item.studentId] = { ...item.componentMarks };
          }
        }
      });

      setGrades(loadedGrades);
      setComponentGrades(loadedComponentGrades);
      setAbsentMap(loadedAbsent);
      setExemptMap(loadedExempt);
      setRemarksMap(loadedRemarks);
      setInitialGrades({ ...loadedGrades });
      setLoadedGradeStudentIds(new Set(gradesList.map(item => item.studentId).filter(Boolean)));
    } catch (error) {
      if (selectedAssessmentIdRef.current === assessment.id) {
        console.error("Error fetching assessment grades:", error);
        toast.error("Failed to load assessment grades.");
      }
    } finally {
      if (selectedAssessmentIdRef.current === assessment.id) {
        setLoadingGrades(false);
      }
    }
  };

  const handleDeleteAssessment = (assessment) => {
    if (!hasDeletePermission) return;
    setAssessmentToDelete(assessment); // just opens the modal
  };

  const confirmDeleteAssessment = async () => {
    const assessment = assessmentToDelete;
    if (!assessment || !hasDeletePermission) return;
    setDeletingId(assessment.id);
    try {
      await deleteAssessment(assessment.id);
      setAssessments((prev) => prev.filter((a) => a.id !== assessment.id));
      if (activeAssessment?.id === assessment.id) {
        setActiveAssessment(null);
        selectedAssessmentIdRef.current = null;
      }
      toast.success('Assessment deleted');
      notifyDataChanged('exams');
      notifyDataChanged('marks');
      setAssessmentToDelete(null);
    } catch (error) {
      toast.error(error?.message || 'Failed to delete assessment.');
    } finally {
      setDeletingId(null);
    }
  };

  const confirmClearMarks = async () => {
    if (!activeAssessment || !hasDeletePermission || clearingMarks) return;
    setClearingMarks(true);
    try {
      const hasSavedOnServer = loadedGradeStudentIds.size > 0 || (activeAssessment._count?.assessmentGrades || 0) > 0;
      if (hasSavedOnServer) {
        await clearAssessmentGrades(activeAssessment.id);
      }

      const emptyGrades = {};
      const emptyFlags = {};
      const emptyComp = {};
      students.forEach((student) => {
        emptyGrades[student.id] = '';
        emptyFlags[student.id] = false;
        emptyComp[student.id] = {};
      });

      setGrades(emptyGrades);
      setComponentGrades(emptyComp);
      setAbsentMap(emptyFlags);
      setExemptMap(emptyFlags);
      setRemarksMap({});
      setInitialGrades(emptyGrades);
      setLoadedGradeStudentIds(new Set());
      setEditingSubmitted(false);

      setAssessments((prev) =>
        prev.map((a) =>
          a.id === activeAssessment.id
            ? { ...a, status: 'PENDING', _count: { ...(a._count || {}), assessmentGrades: 0 } }
            : a
        )
      );
      setActiveAssessment((prev) =>
        prev
          ? { ...prev, status: 'PENDING', _count: { ...(prev._count || {}), assessmentGrades: 0 } }
          : null
      );

      setConfirmClearModal(false);
      setSuccessMsg('All marks cleared.');
      toast.success('All marks cleared. You can now delete this assessment if needed.');
      notifyDataChanged('exams');
      notifyDataChanged('marks');
      setTimeout(() => setSuccessMsg(''), 4000);
    } catch (error) {
      toast.error(error?.message || 'Failed to clear assessment marks.');
    } finally {
      setClearingMarks(false);
    }
  };

  const handleCreateAssessment = async (e) => {
    e.preventDefault();
    if (!hasCreatePermission) return;
    if (!newAssessment.title || !newAssessment.totalMarks) return;
    setCreating(true);
    try {
      const payload = {
        title: newAssessment.title.trim(),
        classId,
        ...(sectionId ? { sectionId } : {}),
        totalMarks: Number(newAssessment.totalMarks),
        date: newAssessment.date || null,
        examId: newAssessment.examId ? newAssessment.examId : null,
        subjectId: newAssessment.subjectId || (subjectsForSelectedClass.length === 1 ? subjectsForSelectedClass[0].id : null)
      };
      const res = await createAssessment(payload);
      const createdAssessment = res?.data;
      if (!createdAssessment || !createdAssessment.id) {
        throw new Error("Failed to create assessment on server");
      }

      const withAccess = {
        ...createdAssessment,
        createdByName:
          createdAssessment.createdByName ||
          createdAssessment.createdBy?.staffProfile?.name ||
          userProfile?.name ||
          userProfile?.displayName ||
          userProfile?.fullName ||
          userProfile?.email ||
          null,
        access: { canEdit: true, canDelete: true, isClassTeacher, canView: true }
      };

      setAssessments(prev => [withAccess, ...prev]);
      setShowCreateModal(false);
      setNewAssessment({ title: '', date: new Date().toISOString().split('T')[0], totalMarks: 100, examId: '', subjectId: '' });
      toast.success("Assessment created successfully!");
      notifyDataChanged('exams');
      notifyDataChanged('marks');

      // Auto-select the newly created assessment
      handleSelectAssessment(withAccess);
    } catch (error) {
      console.error("Error creating assessment:", error);
      toast.error(error?.message || "Failed to create assessment.");
    } finally {
      setCreating(false);
    }
  };

  const handleExamLinkChange = (e) => {
    const selectedExamId = e.target.value;
    const selectedExam = exams.find(ex => ex.id === selectedExamId);

    if (selectedExam && selectedExam.maxMarks) {
      setNewAssessment(prev => ({
        ...prev,
        examId: selectedExamId,
        totalMarks: selectedExam.maxMarks
      }));
    } else {
      setNewAssessment(prev => ({
        ...prev,
        examId: selectedExamId
      }));
    }
  };

  const handleGradeChange = (studentId, value) => {
    // Only allow numbers
    if (value !== '' && isNaN(Number(value))) return;

    // Prevent entering more than max marks
    if (value !== '' && Number(value) > activeAssessment.totalMarks) {
      value = activeAssessment.totalMarks;
    }

    setGrades(prev => ({ ...prev, [studentId]: value }));
  };

  const handleComponentGradeChange = (studentId, compKey, value, compMaxMarks) => {
    if (value !== '' && isNaN(Number(value))) return;
    if (value !== '' && Number(value) < 0) return;
    if (value !== '' && compMaxMarks && Number(value) > compMaxMarks) value = compMaxMarks;

    setComponentGrades((prev) => ({
      ...prev,
      [studentId]: { ...(prev[studentId] || {}), [compKey]: value === '' ? '' : Number(value) }
    }));
  };

  const calculateGrade = (obtained, total) => {
    if (obtained === '' || obtained === undefined || obtained === null || !total) return '-';
    const pct = (Number(obtained) / Number(total)) * 100;
    if (pct >= 91) return 'A1';
    if (pct >= 81) return 'A2';
    if (pct >= 71) return 'B1';
    if (pct >= 61) return 'B2';
    if (pct >= 51) return 'C1';
    if (pct >= 41) return 'C2';
    if (pct >= 33) return 'D';
    return 'E';
  };

  const isStudentMarkEntered = (sId) => {
    if (absentMap[sId] || exemptMap[sId]) return true;
    if (textMode && (remarksMap[sId] || '').trim()) return true;
    if (layoutCols) {
      const comp = componentGrades[sId] || {};
      return (totalCfg?.sources || [])
        .every((k) => comp[k] !== '' && comp[k] !== undefined && comp[k] !== null);
    }
    const v = grades[sId];
    if (v !== '' && v !== undefined && v !== null) return true;
    const comp = componentGrades[sId];
    return !!comp && Object.values(comp).some((x) => x !== '' && x !== undefined && x !== null);
  };
  const pendingMarksCount = students.filter((st) => !isStudentMarkEntered(st.id)).length;
  const allMarksEntered = students.length > 0 && pendingMarksCount === 0;

  const handleSaveGrades = async (isDraft = true) => {
    if (!activeAssessment || savingGrades || submittingMarks) return;
    if (!hasEditPermission) {
      toast.error("You don't have permission to edit marks.");
      return;
    }
    if (isBeforeAssessmentDate(activeAssessment.date)) {
      toast.error(`Marks can be entered only on or after ${String(activeAssessment.date).slice(0, 10)}.`);
      return;
    }
    if (!isDraft && pendingMarksCount > 0) {
      toast.error(`Enter marks (or mark Absent / Exempt) for all students before submitting. ${pendingMarksCount} pending.`);
      return;
    }
    if (isDraft) {
      setSavingGrades(true);
    } else {
      setSubmittingMarks(true);
    }
    setSuccessMsg('');

    try {
      const gradesToUpsert = [];

      students.forEach(student => {
        const sId = student.id;
        const currentVal = grades[sId];
        const currentCompMarks = componentGrades[sId];
        const isAbsent = !!absentMap[sId];
        const isExempt = !!exemptMap[sId];

        if (textMode && !isAbsent && !isExempt) {
          const t = (remarksMap[sId] || '').trim();
          if (t) {
            gradesToUpsert.push({ studentId: sId, marksObtained: 0, remarks: t, isAbsent: false, isExempt: false });
          }
          return;
        }

        const isCurrentBlank = (currentVal === '' || currentVal === undefined || currentVal === null) &&
          (!currentCompMarks || Object.values(currentCompMarks).every(v => v === '' || v === undefined || v === null));

        // Format componentMarks map with ONLY valid active components
        let formattedCompMarks = undefined;
        if (currentCompMarks && typeof currentCompMarks === 'object') {
          const compKeys = activeComponents.length > 0
            ? activeComponents.map(c => c.key)
            : Object.keys(currentCompMarks);
          formattedCompMarks = {};
          compKeys.forEach(k => {
            const v = currentCompMarks[k];
            if (v !== '' && v !== undefined && v !== null && !isNaN(Number(v))) {
              formattedCompMarks[k] = Number(v);
            }
          });
          if (Object.keys(formattedCompMarks).length === 0) {
            formattedCompMarks = undefined;
          }
        }

        // If absent or exempt, always record as 0 marks with flags
        if (isAbsent || isExempt) {
          gradesToUpsert.push({
            studentId: sId,
            marksObtained: 0,
            componentMarks: undefined,
            isAbsent,
            isExempt
          });
        } else if (!isCurrentBlank) {
          const numericVal = Number(currentVal) || 0;
          gradesToUpsert.push({
            studentId: sId,
            marksObtained: numericVal,
            componentMarks: formattedCompMarks,
            isAbsent: false,
            isExempt: false
          });
        }
      });

      // Execute bulk upsert if any grades exist
      if (gradesToUpsert.length > 0) {
        await bulkUpsertAssessmentGrades(activeAssessment.id, {
          grades: gradesToUpsert,
          isDraft
        });
      }

      const upsertedIds = new Set(gradesToUpsert.map((g) => g.studentId));
      const clearedStudentIds = [...loadedGradeStudentIds].filter((sId) => !upsertedIds.has(sId));
      let deletedCleared = false;
      if (clearedStudentIds.length > 0 && hasDeletePermission) {
        await Promise.all(clearedStudentIds.map((sId) => deleteAssessmentGrade(activeAssessment.id, sId)));
        deletedCleared = true;
      }

      // Update baseline after successful save
      const nextLoadedIds = deletedCleared
        ? upsertedIds
        : new Set([...loadedGradeStudentIds, ...upsertedIds]);
      setInitialGrades({ ...grades });
      setLoadedGradeStudentIds(nextLoadedIds);
      const nextCount = nextLoadedIds.size;
      setAssessments((prev) =>
        prev.map((a) =>
          a.id === activeAssessment.id
            ? {
              ...a,
              status: nextCount > 0 ? (isDraft ? 'IN_PROGRESS' : 'SUBMITTED') : 'PENDING',
              _count: { ...(a._count || {}), assessmentGrades: nextCount }
            }
            : a
        )
      );
      setSuccessMsg(isDraft ? 'Draft saved successfully!' : 'Marks submitted to Admin successfully!');
      toast.success(isDraft ? 'Draft saved!' : 'Marks submitted!');
      notifyDataChanged('exams');
      notifyDataChanged('marks');
      setTimeout(() => setSuccessMsg(''), 4000);

      // Update active assessment status locally
      setActiveAssessment((prev) =>
        prev
          ? {
            ...prev,
            status: nextCount > 0 ? (isDraft ? 'IN_PROGRESS' : 'SUBMITTED') : 'PENDING',
            _count: { ...(prev._count || {}), assessmentGrades: nextCount }
          }
          : null
      );
      setEditingSubmitted(false);
    } catch (error) {
      console.error("Error saving grades:", error);
      const errMsg = error?.response?.data?.message || error?.message || "Failed to save grades.";
      toast.error(errMsg);
    } finally {
      setSavingGrades(false);
      setSubmittingMarks(false);
    }
  };

  const generateReportCards = () => {
    if (students.length === 0 || assessments.length === 0) {
      toast.error("Need students and assessments to generate report cards.");
      return;
    }
    const doc = new jsPDF();

    students.forEach((student, index) => {
      if (index > 0) doc.addPage();

      // School & Student Info Header
      doc.setFontSize(24);
      doc.setTextColor(15, 23, 42);
      doc.text("Student Progress Report", 105, 20, { align: "center" });

      doc.setFontSize(14);
      doc.text(`Student: ${student.firstName} ${student.lastName}`, 14, 40);
      doc.text(`Admission No: ${student.admissionNumber}`, 14, 50);

      // Grades Table
      const tableColumn = ["Assessment", "Date", "Marks Achieved", "Total Marks", "Percentage"];
      const tableRows = [];
      let totalAchieved = 0;
      let totalPossible = 0;

      assessments.forEach(assessment => {
        const isCurrentActive = activeAssessment && activeAssessment.id === assessment.id;
        const val = isCurrentActive ? grades[student.id] : assessment.grades?.[student.id];

        if (val !== undefined && val !== '' && val !== null) {
          const numVal = Number(val);
          totalAchieved += numVal;
          totalPossible += assessment.totalMarks;
          const percentage = ((numVal / assessment.totalMarks) * 100).toFixed(1) + '%';
          tableRows.push([
            assessment.title,
            assessment.date,
            numVal,
            assessment.totalMarks,
            percentage
          ]);
        } else {
          tableRows.push([
            assessment.title,
            assessment.date,
            'Not Graded',
            assessment.totalMarks,
            'N/A'
          ]);
        }
      });

      autoTable(doc, {
        head: [tableColumn],
        body: tableRows,
        startY: 60,
        theme: 'grid',
        headStyles: { fillColor: [59, 130, 246] }
      });

      const finalY = doc.lastAutoTable.finalY + 20;

      doc.setFontSize(16);
      if (totalPossible > 0) {
        const overallPercentage = ((totalAchieved / totalPossible) * 100).toFixed(1);
        doc.text(`Overall Performance: ${overallPercentage}%`, 14, finalY);
      } else {
        doc.text(`Overall Performance: N/A`, 14, finalY);
      }

      // Signatures
      doc.setFontSize(12);
      doc.setTextColor(100, 116, 139);
      doc.text("_______________________", 14, finalY + 40);
      doc.text("Class Teacher Signature", 14, finalY + 48);

      doc.text("_______________________", 140, finalY + 40);
      doc.text("Principal Signature", 140, finalY + 48);
    });

    doc.save("Class_Report_Cards.pdf");
  };

  const handlePublishReportCards = async () => {
    if (students.length === 0 || assessments.length === 0) {
      toast.error("Need students and assessments to publish report cards.");
      return;
    }

    setPublishing(true);
    const loadingToast = toast.loading("Publishing report cards to parent portal...");

    try {
      await publishReportCards({ classId });
      toast.dismiss(loadingToast);
      toast.success("Report cards published to parent portal successfully!");
      notifyDataChanged('exams');
      notifyDataChanged('marks');
    } catch (error) {
      console.error("Error publishing report cards:", error);
      toast.dismiss(loadingToast);
      toast.error("Failed to publish report cards.");
    } finally {
      setPublishing(false);
    }
  };

  if (scopeLoading || (!classId && availableUnits.length > 0)) {
    return (
      <div className="flex justify-center items-center h-[80vh]">
        <div className="h-8 w-8 animate-spin rounded-full border-4 border-primary-600 border-t-transparent"></div>
      </div>
    );
  }

  if (!classId) {
    return <div className="p-8 text-center text-slate-500 dark:text-slate-400">You are not assigned to any class or subject.</div>;
  }

  if (loading) {
    return (
      <div className="flex justify-center items-center h-[80vh]">
        <div className="h-8 w-8 animate-spin rounded-full border-4 border-primary-600 border-t-transparent"></div>
      </div>
    );
  }

  return (
    <div className="p-4 sm:p-8 max-w-7xl mx-auto pb-8 flex flex-col min-w-0 w-full">
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-end mb-8 shrink-0 gap-4 w-full">
        <div className="min-w-0">
          <h1 className="text-3xl font-bold text-slate-900 dark:text-white truncate">Grades & Assessments</h1>
          <p className="text-slate-500 dark:text-slate-400 mt-1">
            {isClassTeacher
              ? 'Class Teacher View: Full class progress overview & subject mark entry.'
              : 'Subject Teacher View: Log student performance for your assigned subject.'}
          </p>
          {availableUnits.length > 0 && (
            <div className="mt-3 flex items-center gap-2">
              <label className="text-xs font-bold text-slate-500 uppercase tracking-wider">Class:</label>
              <select
                value={selectedUnitId || ''}
                onChange={(e) => setSelectedUnitId(e.target.value)}
                className="text-xs font-semibold px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-200"
              >
                {availableUnits.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.className}{u.sectionName ? ` - ${u.sectionName}` : ''}
                    {u.isClassTeacher ? ' (Class Teacher)' : u.canEnterMarks ? ' (Subject Teacher)' : ''}
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2 sm:gap-3 w-full sm:w-auto">
          {isClassTeacher && (
            <button
              onClick={generateReportCards}
              className="w-full sm:w-auto flex justify-center items-center gap-2 px-4 py-2 bg-primary-50 text-primary-700 rounded-xl text-sm font-semibold hover:bg-primary-100 dark:hover:bg-slate-700 shadow-sm transition-colors border border-primary-200"
            >
              <Printer size={18} /> Print Report Cards
            </button>
          )}
          {canEnterMarksInClass && hasCreatePermission && (
            <button
              onClick={() => setShowCreateModal(true)}
              className="w-full sm:w-auto justify-center px-4 py-2 bg-primary-600 text-white rounded-xl font-medium hover:bg-primary-700 shadow-sm flex items-center gap-2 transition-colors"
            >
              <Plus size={18} /> New Assessment
            </button>
          )}

        </div>
      </div>

      {successMsg && (
        <div className="mb-6 p-4 bg-green-50 border border-green-200 text-green-800 rounded-xl flex items-center gap-3 animate-fade-in-down shrink-0">
          <CheckCircle2 size={20} className="text-green-600" />
          <span className="font-medium">{successMsg}</span>
        </div>
      )}

      <div className="flex flex-col lg:flex-row gap-4 shrink-0 lg:h-[calc(100vh-3rem)] lg:min-h-[600px]">

        {/* Sidebar - Assessment List */}
        <div className="w-full lg:w-64 max-h-72 lg:max-h-none flex flex-col gap-4 shrink-0 overflow-y-auto">
          <h2 className="text-sm font-bold text-slate-400 dark:text-slate-300 uppercase tracking-wider pl-2">Assessments</h2>

          {assessments.length === 0 ? (
            <div className="bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-2xl p-6 text-center text-slate-500 dark:text-slate-400">
              <FileText size={32} className="mx-auto mb-3 text-slate-300" />
              <p className="font-medium text-slate-900 dark:text-white">No assessments yet</p>
              <p className="text-sm mt-1 mb-4">Create your first exam or assignment.</p>
            </div>
          ) : (
            <div className="space-y-3">
              {assessments.map(assessment => {
                const isActive = activeAssessment?.id === assessment.id;
                // Count graded students
                let gradedCount = 0;
                if (isActive) {
                  gradedCount = Object.values(grades).filter(v => v !== '' && v !== undefined && v !== null).length;
                } else if (assessment.grades) {
                  gradedCount = Object.keys(assessment.grades).length;
                }
                const totalStudents = students.length;
                const isComplete = totalStudents > 0 && gradedCount === totalStudents;

                const hasMarks = (assessment._count?.assessmentGrades || 0) > 0;
                const examLocked = exams.find((e) => e.id === assessment.examId)?.status === 'FINALIZED';
                const canDeleteThis = hasDeletePermission
                  && Boolean(assessment.access?.canDelete)
                  && !hasMarks
                  && !examLocked
                  && assessment.status !== 'LOCKED'
                  && assessment.status !== 'SUBMITTED';
                const showDeleteControl = hasDeletePermission && Boolean(assessment.access?.canDelete);
                const deleteDisabledReason = hasMarks
                  ? 'Cannot delete: marks already entered'
                  : (examLocked || assessment.status === 'LOCKED')
                    ? 'Cannot delete: assessment is locked'
                    : assessment.status === 'SUBMITTED'
                      ? 'Cannot delete: assessment is submitted'
                      : '';
                const creatorName = getAssessmentCreatorName(assessment);

                return (
                  <div key={assessment.id} className="relative group">
                    <button
                      onClick={() => handleSelectAssessment(assessment)}
                      className={`w-full text-left p-4 rounded-2xl border transition-all ${isActive
                        ? 'bg-white dark:bg-slate-900 border-primary-500 shadow-md ring-1 ring-primary-500'
                        : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 hover:border-primary-300 dark:hover:border-slate-700 shadow-sm opacity-80 hover:opacity-100'
                        }`}
                    >
                      <div className="font-bold text-slate-900 dark:text-white truncate pr-7">{assessment.title}</div>
                      <div className="text-xs text-slate-500 dark:text-slate-400 mt-1 flex justify-between">
                        <span>{assessment.date || 'No Date'}</span>
                        <span className="font-mono">{assessment.totalMarks} Marks</span>
                      </div>
                      {assessment.subject && (
                        <div className="text-xs font-semibold text-primary-600 dark:text-primary-400 mt-1">
                          {assessment.subject.name}
                        </div>
                      )}
                      {creatorName && (
                        <div className="text-xs text-slate-500 dark:text-slate-400 mt-1 truncate">
                          Created by {creatorName}
                        </div>
                      )}

                      <div className="mt-3 pt-3 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between">
                        <span className="text-xs font-medium text-slate-500 dark:text-slate-400">Progress</span>
                        <span className={`text-xs font-bold ${isComplete ? 'text-green-600' : 'text-primary-600'}`}>
                          {gradedCount} / {totalStudents} Graded
                        </span>
                      </div>
                    </button>
                    {showDeleteControl && (
                      <button
                        type="button"
                        onClick={() => canDeleteThis && handleDeleteAssessment(assessment)}
                        disabled={!canDeleteThis || deletingId === assessment.id}
                        title={canDeleteThis ? 'Delete assessment' : deleteDisabledReason}
                        className={`absolute top-3 right-3 p-1.5 rounded-lg transition-all ${canDeleteThis
                            ? 'text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40 sm:opacity-0 sm:group-hover:opacity-100 focus:opacity-100 disabled:opacity-50'
                            : 'text-slate-300 dark:text-slate-600 cursor-not-allowed sm:opacity-0 sm:group-hover:opacity-70 focus:opacity-70'
                          }`}
                      >
                        <Trash2 size={15} />
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Main Content - Grading Interface */}
        <div className={`bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 shadow-sm flex flex-col overflow-hidden ${expanded && activeAssessment
          ? 'fixed inset-0 z-[60]'
          : 'flex-1 min-w-0 h-[80vh] lg:h-auto lg:min-h-0 rounded-3xl'}`}>
          {activeAssessment ? (
            <>
              {/* Header */}
              {(() => {
                const linkedExam = exams.find(e => e.id === activeAssessment.examId);
                const isLocked = activeAssessment.status === 'LOCKED' || linkedExam?.status === 'FINALIZED';

                const notYetOpen = isBeforeAssessmentDate(activeAssessment.date);
                const canEditMarks = Boolean(activeAssessment.access?.canEdit) && hasEditPermission;
                const isSubmitted = activeAssessment.status === 'SUBMITTED';
                const marksReadOnly = isLocked || notYetOpen || !canEditMarks || (isSubmitted && !editingSubmitted);

                return (
                  <>
                    {isLocked && (
                      <div className="bg-amber-500/10 border-b border-amber-500/20 px-6 py-2.5 flex items-center gap-2 text-xs font-semibold text-amber-700 dark:text-amber-300">
                        <Lock size={15} className="shrink-0" />
                        <span>This assessment is locked by administration. Marks are read-only for teachers. Contact Admin for changes.</span>
                      </div>
                    )}

                    {!isLocked && notYetOpen && (
                      <div className="bg-sky-50 dark:bg-sky-950/40 border-b border-sky-200 dark:border-sky-900 px-6 py-2.5 flex items-center gap-2 text-xs font-semibold text-sky-800 dark:text-sky-300">
                        <Lock size={15} className="shrink-0 text-sky-600" />
                        <span>Mark entry opens on {String(activeAssessment.date).slice(0, 10)}. You can enter marks on or after this date.</span>
                      </div>
                    )}

                    <div className="px-4 py-3 border-b border-slate-100 dark:border-slate-800 bg-slate-50 dark:bg-slate-800 flex flex-wrap justify-between items-center gap-3">
                      <div>
                        <div className="flex items-center gap-3">
                          <h2 className="text-xl font-black text-slate-900 dark:text-white flex items-center gap-2">
                            <BookOpen size={20} className="text-primary-600" />
                            {activeAssessment.title}
                          </h2>
                          <button
                            type="button"
                            onClick={() => setExpanded((v) => !v)}
                            className="order-last px-3 py-1 rounded-lg border border-slate-300 dark:border-slate-600 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700"
                          >
                            {expanded ? 'Exit full screen (Esc)' : 'Full screen'}
                          </button>
                          <span className={`text-xs px-2.5 py-0.5 rounded-full font-bold uppercase tracking-wider ${isLocked
                            ? 'bg-red-500/10 text-red-600 border border-red-500/20'
                            : activeAssessment.status === 'SUBMITTED'
                              ? 'bg-blue-500/10 text-blue-600 border border-blue-500/20'
                              : 'bg-amber-500/10 text-amber-600 border border-amber-500/20'
                            }`}>
                            {isLocked ? 'Locked' : activeAssessment.status || 'Draft'}
                          </span>
                        </div>
                        <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
                          Grading out of <span className="font-bold text-slate-700 dark:text-slate-200">{activeAssessment.totalMarks}</span> total marks
                          {activeAssessment.passingMarks !== null && activeAssessment.passingMarks !== undefined && ` • Pass marks: ${Number(activeAssessment.passingMarks)}`}
                          {activeAssessment.weightage !== null && activeAssessment.weightage !== undefined && ` • Weightage: ${Number(activeAssessment.weightage)}%`}
                          {linkedExam && ` • Linked to ${linkedExam.name}`}
                          {activeAssessment.subject && ` • Subject: ${activeAssessment.subject.name}`}
                          {getAssessmentCreatorName(activeAssessment) && ` • Created by ${getAssessmentCreatorName(activeAssessment)}`}
                        </p>
                      </div>

                      {!isLocked && canEditMarks && notYetOpen ? (
                        <span className="text-xs font-semibold px-3 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-700">
                          Opens on {String(activeAssessment.date).slice(0, 10)}
                        </span>
                      ) : !isLocked && canEditMarks && isSubmitted && !editingSubmitted ? (
                        <div className="flex items-center gap-2">
                          <span className="text-xs font-semibold px-3 py-2 rounded-xl bg-emerald-50 dark:bg-emerald-900/20 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800">
                            Marks submitted to Admin
                          </span>
                          <button
                            onClick={() => setEditingSubmitted(true)}
                            className="flex justify-center items-center gap-2 px-4 py-2 bg-slate-100 dark:bg-slate-700 text-slate-700 dark:text-slate-200 rounded-xl text-sm font-semibold hover:bg-slate-200 dark:hover:bg-slate-600 shadow-sm transition-colors"
                          >
                            <Pencil size={16} /> Enable Editing
                          </button>
                        </div>
                      ) : !isLocked && canEditMarks ? (
                        <div className="flex flex-wrap items-center gap-2">
                          {hasDeletePermission && !loadingGrades && (loadedGradeStudentIds.size > 0 || (activeAssessment._count?.assessmentGrades || 0) > 0 || students.some((s) => isStudentMarkEntered(s.id))) && (
                            <button
                              type="button"
                              onClick={() => setConfirmClearModal(true)}
                              disabled={clearingMarks || savingGrades || submittingMarks}
                              title="Clear all entered marks so you can re-enter marks or delete this assessment"
                              className="flex justify-center items-center gap-2 px-4 py-2 bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-800 rounded-xl text-sm font-semibold hover:bg-rose-100 dark:hover:bg-rose-900/40 shadow-sm disabled:opacity-50 transition-colors"
                            >
                              <RotateCcw size={16} />
                              Clear Marks
                            </button>
                          )}
                          <button
                            onClick={() => handleSaveGrades(true)}
                            disabled={savingGrades || submittingMarks || clearingMarks || loadingGrades || students.length === 0}
                            className="flex justify-center items-center gap-2 px-4 py-2 bg-slate-100 dark:bg-slate-700 text-slate-700 dark:text-slate-200 rounded-xl text-sm font-semibold hover:bg-slate-200 dark:hover:bg-slate-600 shadow-sm disabled:opacity-50 transition-colors"
                          >
                            {savingGrades ? <div className="h-4 w-4 animate-spin rounded-full border-2 border-slate-600 border-t-transparent"></div> : <Save size={16} />}
                            {savingGrades ? 'Saving...' : 'Save Draft'}
                          </button>
                          {allMarksEntered ? (
                            <button
                              onClick={() => handleSaveGrades(false)}
                              disabled={savingGrades || submittingMarks || clearingMarks || loadingGrades || students.length === 0}
                              className="flex justify-center items-center gap-2 px-4 py-2 bg-primary-600 text-white rounded-xl text-sm font-semibold hover:bg-primary-700 shadow-sm disabled:opacity-50 transition-colors"
                            >
                              {submittingMarks ? <div className="h-4 w-4 animate-spin rounded-full border-2 border-white border-t-transparent"></div> : <Send size={16} />}
                              {submittingMarks ? 'Submitting...' : 'Submit to Admin'}
                            </button>
                          ) : (
                            !loadingGrades && students.length > 0 && (
                              <span className="text-xs font-semibold px-3 py-2 rounded-xl bg-amber-50 dark:bg-amber-900/20 text-amber-700 dark:text-amber-300 border border-amber-200 dark:border-amber-800">
                                {pendingMarksCount} of {students.length} pending — enter all marks to submit
                              </span>
                            )
                          )}
                        </div>
                      ) : null}
                    </div>

                    {layoutCols && layoutMax && Number(activeAssessment.totalMarks) !== layoutMax && (
                      <div className="bg-amber-50 dark:bg-amber-950/30 border-b border-amber-200 dark:border-amber-900 px-6 py-2 text-xs font-semibold text-amber-800 dark:text-amber-300">
                        This template's Total is out of {layoutMax}, but this exam subject is out of {activeAssessment.totalMarks}.
                        Marks are saved scaled to {activeAssessment.totalMarks}.
                      </div>
                    )}

                    {/* Data Table */}
                    <div className="flex-1 overflow-y-auto overflow-x-auto w-full min-w-0">
                      {loadingGrades ? (
                        <div className="flex justify-center items-center h-48">
                          <div className="h-6 w-6 animate-spin rounded-full border-2 border-primary-600 border-t-transparent"></div>
                        </div>
                      ) : (
                        <table className="w-full text-left border-collapse min-w-max">
                          <thead className="sticky top-0 bg-slate-50 dark:bg-slate-800 shadow-sm z-10">
                            <tr className="border-b border-slate-200 dark:border-slate-700 text-slate-500 dark:text-slate-400 text-xs uppercase tracking-wider font-semibold">
                              <th className="px-3 py-2.5 pl-6 min-w-[170px]">Student</th>
                              <th className="px-3 py-2.5 text-center w-20">Absent</th>
                              <th className="px-3 py-2.5 text-center w-20">Exempt</th>
                              {layoutCols ? (
                                <>
                                  {layoutCols.map((c) => (
                                    <th key={c.key} className="px-3 py-2.5 text-center min-w-[110px]">
                                      <div className="font-bold text-slate-800 dark:text-slate-100">{c.label}</div>
                                      {c.type !== 'grade' && (
                                        <div className="text-[10px] text-slate-400 font-normal">
                                          Max {c.type === 'total'
                                            ? (layoutMax || '')
                                            : (activeComponents.find((x) => x.key === c.key)?.maxMarks ?? '')}
                                        </div>
                                      )}
                                    </th>
                                  ))}
                                </>
                              ) : activeComponents.length > 0 ? (
                                <>
                                  {activeComponents.map((comp) => (
                                    <th key={comp.key} className="px-3 py-2.5 text-center min-w-[110px]">
                                      <div className="font-bold text-slate-800 dark:text-slate-100">{comp.label}</div>
                                      <div className="text-[10px] text-slate-400 font-normal">Max {comp.maxMarks}</div>
                                    </th>
                                  ))}
                                  <th className="px-3 py-2.5 text-center min-w-[120px]">
                                    <div className="font-bold text-slate-800 dark:text-slate-100">Total</div>
                                    <div className="text-[10px] text-slate-400 font-normal">Max {activeAssessment.totalMarks}</div>
                                  </th>
                                  <th className="px-3 py-2.5 text-center min-w-[90px] pr-6">Grade</th>
                                </>
                              ) : (
                                <th className="px-3 py-2.5 w-48 text-right pr-6">
                                  {textMode ? 'Entry' : 'Marks Achieved'}
                                </th>
                              )}
                            </tr>
                          </thead>
                          <tbody
                            className="divide-y divide-slate-100 dark:divide-slate-800"
                            onKeyDown={(e) => {
                              const el = e.target;
                              if (e.key !== 'Enter' || el.tagName !== 'INPUT' || el.type === 'checkbox') return;
                              e.preventDefault();
                              const cell = el.closest('td');
                              let row = cell.parentElement.nextElementSibling;
                              while (row) {
                                const next = row.children[cell.cellIndex]?.querySelector('input:not(:disabled)');
                                if (next) {
                                  next.focus();
                                  next.select();
                                  return;
                                }
                                row = row.nextElementSibling;
                              }
                            }}
                          >
                            {students.length === 0 ? (
                              <tr>
                                <td colSpan={layoutCols ? layoutCols.length + 3 : activeComponents.length > 0 ? activeComponents.length + 5 : 4} className="p-16 text-center text-slate-500 dark:text-slate-400">
                                  <GraduationCap size={40} className="mx-auto mb-4 text-slate-300" />
                                  <p className="font-bold text-slate-900 dark:text-white">No students enrolled</p>
                                </td>
                              </tr>
                            ) : (
                              students.map((student) => {
                                const isAbsent = !!absentMap[student.id];
                                const isExempt = !!exemptMap[student.id];
                                const val = grades[student.id];
                                const percentage = (!isAbsent && !isExempt && val !== '' && val !== undefined && val !== null)
                                  ? ((Number(val) / activeAssessment.totalMarks) * 100).toFixed(0)
                                  : null;
                                const studentGrade = (!isAbsent && !isExempt && val !== '' && val !== undefined && val !== null)
                                  ? calculateGrade(val, activeAssessment.totalMarks)
                                  : null;

                                const layoutResult = layoutCols
                                  ? computeColumns(layoutCols, componentGrades[student.id] || {}, totalCfg)
                                  : null;

                                return (
                                  <tr key={student.id} className="hover:bg-slate-50/50 dark:hover:bg-slate-800/50 transition-colors">
                                    <td className="px-3 py-2.5 pl-6">
                                      <div className="flex items-center gap-3">
                                        <div className="w-8 h-8 rounded-full bg-slate-100 dark:bg-slate-700 text-slate-600 dark:text-slate-300 flex items-center justify-center font-bold text-xs border border-slate-200 dark:border-slate-700">
                                          {student.firstName.charAt(0)}{student.lastName.charAt(0)}
                                        </div>
                                        <div className="font-bold text-slate-900 dark:text-white">
                                          {student.firstName} {student.lastName}
                                          <div className="font-mono text-xs font-normal text-slate-500 dark:text-slate-400">{student.admissionNumber}</div>
                                        </div>
                                      </div>
                                    </td>
                                    <td className="px-3 py-2.5 text-center">
                                      <input
                                        type="checkbox"
                                        disabled={marksReadOnly}
                                        checked={isAbsent}
                                        onChange={(e) => {
                                          const checked = e.target.checked;
                                          setAbsentMap(prev => ({ ...prev, [student.id]: checked }));
                                          if (checked) {
                                            setExemptMap(prev => ({ ...prev, [student.id]: false }));
                                            setGrades(prev => ({ ...prev, [student.id]: 0 }));
                                          }
                                        }}
                                        className="h-4 w-4 rounded border-slate-300 text-rose-600 focus:ring-rose-500 disabled:opacity-50"
                                      />
                                    </td>
                                    <td className="px-3 py-2.5 text-center">
                                      <input
                                        type="checkbox"
                                        disabled={marksReadOnly}
                                        checked={isExempt}
                                        onChange={(e) => {
                                          const checked = e.target.checked;
                                          setExemptMap(prev => ({ ...prev, [student.id]: checked }));
                                          if (checked) {
                                            setAbsentMap(prev => ({ ...prev, [student.id]: false }));
                                            setGrades(prev => ({ ...prev, [student.id]: 0 }));
                                          }
                                        }}
                                        className="h-4 w-4 rounded border-slate-300 text-amber-600 focus:ring-amber-500 disabled:opacity-50"
                                      />
                                    </td>

                                    {layoutCols ? (
                                      <>
                                        {layoutCols.map((c) => {
                                          if (c.type === 'mark' || c.type === 'highest') {
                                            const comp = activeComponents.find((x) => x.key === c.key);
                                            const compVal = componentGrades[student.id]?.[c.key];
                                            const hasVal = compVal !== undefined && compVal !== '' && compVal !== null;
                                            return (
                                              <td key={c.key} className="px-3 py-2.5 text-center">
                                                {isAbsent ? (
                                                  <span className="text-[10px] font-bold text-rose-600 bg-rose-50 dark:bg-rose-950/40 px-1.5 py-0.5 rounded">ABS</span>
                                                ) : isExempt ? (
                                                  <span className="text-[10px] font-bold text-amber-600 bg-amber-50 dark:bg-amber-950/40 px-1.5 py-0.5 rounded">EXM</span>
                                                ) : (
                                                  <input
                                                    type="number"
                                                    min="0"
                                                    max={comp?.maxMarks}
                                                    disabled={marksReadOnly}
                                                    value={hasVal ? compVal : ''}
                                                    onChange={(e) => handleComponentGradeChange(student.id, c.key, e.target.value, comp?.maxMarks)}
                                                    placeholder="--"
                                                    className={`w-20 px-2 py-1.5 text-center rounded-lg border font-mono font-bold focus:ring-2 focus:ring-primary-500 transition-colors disabled:opacity-60 disabled:bg-slate-100 ${hasVal
                                                      ? 'border-green-300 bg-green-50 text-green-900 dark:bg-green-950/30 dark:text-green-200'
                                                      : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900'}`}
                                                  />
                                                )}
                                              </td>
                                            );
                                          }
                                          const v = layoutResult?.values?.[c.key];
                                          const has = v !== '' && v !== undefined && v !== null;
                                          return (
                                            <td key={c.key} className="px-3 py-2.5 text-center">
                                              {isAbsent ? (
                                                <span className="text-xs font-bold text-rose-600 bg-rose-50 dark:bg-rose-950/40 px-2 py-0.5 rounded border border-rose-200 dark:border-rose-900">ABSENT</span>
                                              ) : isExempt ? (
                                                <span className="text-xs font-bold text-amber-600 bg-amber-50 dark:bg-amber-950/40 px-2 py-0.5 rounded border border-amber-200 dark:border-amber-900">EXEMPT</span>
                                              ) : has ? (
                                                <span className="px-2.5 py-1 rounded-lg font-mono font-black text-sm bg-primary-50 text-primary-700 dark:bg-primary-950/40 dark:text-primary-300 border border-primary-200 dark:border-primary-800">{v}</span>
                                              ) : (
                                                <span className="text-slate-400 text-xs">--</span>
                                              )}
                                            </td>
                                          );
                                        })}
                                      </>
                                    ) : activeComponents.length > 0 ? (
                                      <>
                                        {/* Individual Assessment Component Columns */}
                                        {activeComponents.map((comp) => {
                                          const compVal = componentGrades[student.id]?.[comp.key];
                                          const hasVal = compVal !== undefined && compVal !== '' && compVal !== null;
                                          return (
                                            <td key={comp.key} className="px-3 py-2.5 text-center">
                                              {isAbsent ? (
                                                <span className="text-[10px] font-bold text-rose-600 bg-rose-50 dark:bg-rose-950/40 px-1.5 py-0.5 rounded">ABS</span>
                                              ) : isExempt ? (
                                                <span className="text-[10px] font-bold text-amber-600 bg-amber-50 dark:bg-amber-950/40 px-1.5 py-0.5 rounded">EXM</span>
                                              ) : (
                                                <input
                                                  type="number"
                                                  min="0"
                                                  max={comp.maxMarks}
                                                  disabled={marksReadOnly}
                                                  value={hasVal ? compVal : ''}
                                                  onChange={(e) => handleComponentGradeChange(student.id, comp.key, e.target.value, comp.maxMarks)}
                                                  placeholder="--"
                                                  className={`w-20 px-2 py-1.5 text-center rounded-lg border font-mono font-bold focus:ring-2 focus:ring-primary-500 transition-colors disabled:opacity-60 disabled:bg-slate-100 ${hasVal
                                                    ? 'border-green-300 bg-green-50 text-green-900 dark:bg-green-950/30 dark:text-green-200'
                                                    : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900'
                                                    }`}
                                                />
                                              )}
                                            </td>
                                          );
                                        })}

                                        {/* Total Marks Column */}
                                        <td className="px-3 py-2.5 text-center">
                                          {isAbsent ? (
                                            <span className="text-xs font-bold text-rose-600 bg-rose-50 dark:bg-rose-950/40 px-2 py-0.5 rounded border border-rose-200 dark:border-rose-900">
                                              ABSENT
                                            </span>
                                          ) : isExempt ? (
                                            <span className="text-xs font-bold text-amber-600 bg-amber-50 dark:bg-amber-950/40 px-2 py-0.5 rounded border border-amber-200 dark:border-amber-900">
                                              EXEMPT
                                            </span>
                                          ) : (
                                            <div className="flex items-center justify-center">
                                              <span className={`px-2.5 py-1 rounded-lg font-mono font-black text-sm ${val !== '' && val !== undefined
                                                ? 'bg-primary-50 text-primary-700 dark:bg-primary-950/40 dark:text-primary-300 border border-primary-200 dark:border-primary-800'
                                                : 'text-slate-400'
                                                }`}>
                                                {val !== '' && val !== undefined ? val : '--'}
                                              </span>
                                            </div>
                                          )}
                                        </td>

                                        {/* Grade Column */}
                                        <td className="px-3 py-2.5 pr-6 text-center">
                                          {!isAbsent && !isExempt && studentGrade ? (
                                            <>
                                              <span className={`text-xs font-black px-2 py-0.5 rounded ${['A1', 'A2', 'B1'].includes(studentGrade)
                                                ? 'bg-green-100 text-green-800 dark:bg-green-950/50 dark:text-green-300'
                                                : ['B2', 'C1', 'C2'].includes(studentGrade)
                                                  ? 'bg-blue-100 text-blue-800 dark:bg-blue-950/50 dark:text-blue-300'
                                                  : 'bg-amber-100 text-amber-800 dark:bg-amber-950/50 dark:text-amber-300'
                                                }`}>
                                                {studentGrade} {percentage ? `(${percentage}%)` : ''}
                                              </span>
                                              {activeAssessment.passingMarks !== null && activeAssessment.passingMarks !== undefined && val !== '' && val !== undefined && (
                                                <span className={`ml-1.5 text-[10px] font-bold px-1.5 py-0.5 rounded ${Number(val) >= Number(activeAssessment.passingMarks) ? 'bg-green-50 text-green-700' : 'bg-rose-50 text-rose-700'}`}>
                                                  {Number(val) >= Number(activeAssessment.passingMarks) ? 'Pass' : 'Fail'}
                                                </span>
                                              )}
                                            </>
                                          ) : (
                                            <span className="text-slate-400 text-xs">--</span>
                                          )}
                                        </td>
                                      </>
                                    ) : (
                                      /* Fallback: single Marks Achieved column if template has no components */
                                      <td className="px-3 py-2.5 pr-6 text-right">
                                        <div className="flex items-center justify-end gap-3">
                                          {isAbsent ? (
                                            <span className="text-xs font-bold text-rose-600 bg-rose-50 px-2 py-0.5 rounded border border-rose-200">ABSENT</span>
                                          ) : isExempt ? (
                                            <span className="text-xs font-bold text-amber-600 bg-amber-50 px-2 py-0.5 rounded border border-amber-200">EXEMPT</span>
                                          ) : textMode ? (
                                            <input
                                              type="text"
                                              maxLength={100}
                                              disabled={marksReadOnly}
                                              value={remarksMap[student.id] || ''}
                                              onChange={(e) => setRemarksMap((p) => ({ ...p, [student.id]: e.target.value }))}
                                              placeholder="Enter Grade"
                                              className="w-48 px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 disabled:opacity-60"
                                            />
                                          ) : (
                                            <>
                                              {percentage !== null && (
                                                <span className={`text-xs font-bold ${Number(percentage) >= 50 ? 'text-green-600' : 'text-red-600'}`}>{percentage}%</span>
                                              )}
                                              <div className="relative">
                                                <input
                                                  type="number"
                                                  min="0"
                                                  disabled={marksReadOnly}
                                                  max={activeAssessment.totalMarks}
                                                  value={grades[student.id] === undefined || grades[student.id] === '' ? '' : grades[student.id]}
                                                  onChange={(e) => handleGradeChange(student.id, e.target.value)}
                                                  placeholder="--"
                                                  className={`w-24 px-3 py-2 text-right rounded-lg border font-mono font-bold focus:ring-2 focus:ring-primary-500 transition-colors disabled:opacity-60 disabled:bg-slate-100 ${grades[student.id] !== '' && grades[student.id] !== undefined ? 'border-green-300 bg-green-50 text-green-900' : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900'}`}
                                                />
                                              </div>
                                            </>
                                          )}
                                        </div>
                                      </td>
                                    )}
                                  </tr>
                                );
                              })
                            )}
                          </tbody>
                        </table>
                      )}
                    </div>
                  </>
                );
              })()}
            </>
          ) : (
            <div className="flex-1 flex flex-col items-center justify-center text-slate-400 dark:text-slate-300 p-12 text-center">
              <FileText size={64} className="mb-4 text-slate-200" />
              <h3 className="text-xl font-bold text-slate-900 dark:text-white mb-2">Select an Assessment</h3>
              <p>Choose an assessment from the sidebar or create a new one to start grading.</p>
            </div>
          )}
        </div>

      </div>

      {/* Create Modal */}
      {showCreateModal && (
        <div className="fixed inset-0 bg-slate-900/50 backdrop-blur-sm flex items-center justify-center z-[70] p-4 sm:p-6">
          <div className="bg-white dark:bg-slate-900 rounded-3xl w-full max-w-2xl shadow-2xl overflow-hidden animate-fade-in-up flex flex-col max-h-[90vh]">
            <div className="p-6 border-b border-slate-100 dark:border-slate-800 flex justify-between items-center bg-slate-50 dark:bg-slate-800 shrink-0">
              <div>
                <h2 className="text-xl font-bold text-slate-900 dark:text-white">New Assessment</h2>
                <p className="text-xs font-semibold text-slate-500 mt-0.5">
                  For: {selectedUnit?.className}{selectedUnit?.sectionName ? ` - ${selectedUnit.sectionName}` : ''}
                </p>
              </div>
              <button onClick={() => setShowCreateModal(false)} className="p-2 text-slate-400 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-600 rounded-full transition-colors">
                <X size={20} />
              </button>
            </div>

            <form onSubmit={handleCreateAssessment} className="flex-1 overflow-y-auto custom-scrollbar flex flex-col">
              <div className="p-6 space-y-6 flex-1">
                <div>
                  <label className="block text-sm font-semibold text-slate-700 dark:text-slate-200 mb-1">Assessment Title</label>
                  <input
                    type="text" required
                    value={newAssessment.title}
                    onChange={(e) => setNewAssessment({ ...newAssessment, title: e.target.value })}
                    placeholder="e.g. Chapter 3 Quiz"
                    className="w-full px-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 focus:ring-2 focus:ring-primary-500 bg-white dark:bg-slate-900"
                  />
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                  <div>
                    <label className="block text-sm font-semibold text-slate-700 dark:text-slate-200 mb-1">Date</label>
                    <input
                      type="date" required
                      value={newAssessment.date}
                      onChange={(e) => setNewAssessment({ ...newAssessment, date: e.target.value })}
                      className="w-full px-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 focus:ring-2 focus:ring-primary-500 bg-white dark:bg-slate-900"
                    />
                  </div>
                  <div>
                    <label className="block text-sm font-semibold text-slate-700 dark:text-slate-200 mb-1">Total Marks</label>
                    <input
                      type="number" min="1" required
                      value={newAssessment.totalMarks}
                      onChange={(e) => setNewAssessment({ ...newAssessment, totalMarks: e.target.value })}
                      disabled={!!newAssessment.examId}
                      className={`w-full px-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 focus:ring-2 focus:ring-primary-500 bg-white dark:bg-slate-900 ${newAssessment.examId ? 'opacity-50 cursor-not-allowed bg-slate-50 dark:bg-slate-800' : ''}`}
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-sm font-semibold text-slate-700 dark:text-slate-200 mb-1">Subject</label>
                  <select
                    value={newAssessment.subjectId || ''}
                    onChange={(e) => setNewAssessment(prev => ({ ...prev, subjectId: e.target.value }))}
                    className="w-full px-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 focus:ring-2 focus:ring-primary-500 bg-white dark:bg-slate-900"
                  >
                    <option value="">-- Select Subject (Optional) --</option>
                    {subjectsForSelectedClass.map(sub => (
                      <option key={sub.id} value={sub.id}>
                        {sub.name} {sub.code ? `(${sub.code})` : ''}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-sm font-semibold text-slate-700 dark:text-slate-200 mb-1">Link to Formal Exam (Optional)</label>
                  <select
                    value={newAssessment.examId || ''}
                    onChange={handleExamLinkChange}
                    className="w-full px-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 focus:ring-2 focus:ring-primary-500 bg-white dark:bg-slate-900"
                  >
                    <option value="">-- No Exam Link --</option>
                    {examsForSelectedClass.map(exam => (
                      <option key={exam.id} value={exam.id}>
                        {exam.name} {exam.term ? `(${exam.term})` : ''}
                      </option>
                    ))}
                  </select>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">Linking to an exam will include these marks in the formal Report Card.</p>
                </div>
              </div>

              <div className="p-6 bg-slate-50 dark:bg-slate-800 border-t border-slate-100 dark:border-slate-800 flex justify-end gap-3 shrink-0">
                <button
                  type="button"
                  onClick={() => setShowCreateModal(false)}
                  className="px-5 py-2.5 text-slate-600 dark:text-slate-300 font-medium hover:bg-slate-200 dark:hover:bg-slate-600 rounded-xl transition-colors"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={creating}
                  className="w-full sm:w-auto px-4 py-2 bg-primary-600 text-white text-sm font-semibold hover:bg-primary-700 rounded-xl shadow-sm disabled:opacity-50 transition-colors"
                >
                  {creating ? 'Creating...' : 'Create Assessment'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
      {/* Delete Assessment Confirmation Modal */}
      {assessmentToDelete && (
        <div
          className="fixed inset-0 bg-slate-900/50 backdrop-blur-sm flex items-center justify-center z-[70] p-4"
          onClick={() => !deletingId && setAssessmentToDelete(null)}
        >
          <div
            className="bg-white dark:bg-slate-900 rounded-3xl w-full max-w-md shadow-2xl overflow-hidden animate-fade-in-up"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="p-6">
              <div className="flex items-center gap-3 mb-4">
                <div className="h-12 w-12 rounded-2xl bg-rose-50 dark:bg-rose-950/40 flex items-center justify-center shrink-0">
                  <Trash2 size={22} className="text-rose-600" />
                </div>
                <h2 className="text-xl font-bold text-slate-900 dark:text-white">Delete assessment?</h2>
              </div>

              <p className="text-sm text-slate-600 dark:text-slate-300 mb-4">
                You're about to delete{' '}
                <span className="font-bold text-slate-900 dark:text-white">{assessmentToDelete.title}</span>
                {assessmentToDelete.subject?.name ? ` (${assessmentToDelete.subject.name})` : ''}.
              </p>

              <div className="rounded-xl border border-rose-200 dark:border-rose-900 bg-rose-50 dark:bg-rose-950/30 px-4 py-3 text-sm text-rose-700 dark:text-rose-300">
                This cannot be undone. Assessments that already have marks entered cannot be deleted.
              </div>
            </div>

            <div className="px-6 py-4 bg-slate-50 dark:bg-slate-800 border-t border-slate-100 dark:border-slate-800 flex justify-end items-center gap-3">
              <button
                type="button"
                onClick={() => setAssessmentToDelete(null)}
                disabled={!!deletingId}
                className="px-5 py-2.5 text-slate-600 dark:text-slate-300 font-semibold hover:bg-slate-200 dark:hover:bg-slate-600 rounded-xl transition-colors disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={confirmDeleteAssessment}
                disabled={!!deletingId}
                className="flex items-center gap-2 px-5 py-2.5 bg-red-600 hover:bg-red-700 text-white font-bold rounded-xl shadow-sm transition-colors disabled:opacity-60"
              >
                {deletingId ? (
                  <div className="h-4 w-4 animate-spin rounded-full border-2 border-white border-t-transparent"></div>
                ) : (
                  <Trash2 size={16} />
                )}
                {deletingId ? 'Deleting...' : 'Delete'}
              </button>
            </div>
          </div>
        </div>
      )}
      {/* Clear All Marks Confirmation Modal */}
      {confirmClearModal && activeAssessment && (
        <div
          className="fixed inset-0 bg-slate-900/50 backdrop-blur-sm flex items-center justify-center z-[70] p-4"
          onClick={() => !clearingMarks && setConfirmClearModal(false)}
        >
          <div
            className="bg-white dark:bg-slate-900 rounded-3xl w-full max-w-md shadow-2xl overflow-hidden animate-fade-in-up"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="p-6">
              <div className="flex items-center gap-3 mb-4">
                <div className="h-12 w-12 rounded-2xl bg-rose-50 dark:bg-rose-950/40 flex items-center justify-center shrink-0">
                  <RotateCcw size={22} className="text-rose-600" />
                </div>
                <h2 className="text-xl font-bold text-slate-900 dark:text-white">Clear all marks?</h2>
              </div>

              <p className="text-sm text-slate-600 dark:text-slate-300 mb-4">
                You're about to clear all entered marks, absent/exempt flags, and remarks for{' '}
                <span className="font-bold text-slate-900 dark:text-white">{activeAssessment.title}</span>
                {activeAssessment.subject?.name ? ` (${activeAssessment.subject.name})` : ''}.
              </p>

              <div className="rounded-xl border border-amber-200 dark:border-amber-900 bg-amber-50 dark:bg-amber-950/30 px-4 py-3 text-sm text-amber-800 dark:text-amber-300">
                This action cannot be undone. Once cleared, the assessment resets to Pending and can be deleted.
              </div>
            </div>

            <div className="px-6 py-4 bg-slate-50 dark:bg-slate-800 border-t border-slate-100 dark:border-slate-800 flex justify-end items-center gap-3">
              <button
                type="button"
                onClick={() => setConfirmClearModal(false)}
                disabled={clearingMarks}
                className="px-5 py-2.5 text-slate-600 dark:text-slate-300 font-semibold hover:bg-slate-200 dark:hover:bg-slate-600 rounded-xl transition-colors disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={confirmClearMarks}
                disabled={clearingMarks}
                className="flex items-center gap-2 px-5 py-2.5 bg-red-600 hover:bg-red-700 text-white font-bold rounded-xl shadow-sm transition-colors disabled:opacity-60"
              >
                {clearingMarks ? (
                  <div className="h-4 w-4 animate-spin rounded-full border-2 border-white border-t-transparent"></div>
                ) : (
                  <RotateCcw size={16} />
                )}
                {clearingMarks ? 'Clearing...' : 'Clear All Marks'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
