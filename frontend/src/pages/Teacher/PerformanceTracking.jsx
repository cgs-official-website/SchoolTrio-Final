import React, { useState, useEffect, useRef } from 'react';
import { useAuth } from '../../context/AuthContext';
import usePermissions from '../../hooks/usePermissions';
import { listMyClasses } from '../../api/classes';
import { flattenClassesWithSections } from '../../utils/classSorting';
import {
  listStudents,
  updateStudentPerformanceStatus
} from '../../api/students';
import {
  listAttendanceSessions,
  getAttendanceSession
} from '../../api/attendance';
import {
  listAssessments,
  getAssessmentGrades
} from '../../api/assessments';
import { LuTrendingUp, LuSearch, LuDownload, LuAward, LuX, LuFileDown, LuUsers } from 'react-icons/lu';
import { notifyDataChanged } from '../../utils/liveData';
import toast from 'react-hot-toast';
import PerformanceHistory from '../../components/PerformanceHistory';
import * as XLSX from 'xlsx';

export function getStatusColorClass(status) {
  switch (status) {
    case 'excellent': return 'text-purple-700 bg-purple-100';
    case 'improving': return 'text-green-700 bg-green-100';
    case 'stable': return 'text-blue-700 bg-blue-100';
    case 'warning': return 'text-amber-700 bg-amber-100';
    case 'critical': return 'text-red-700 bg-red-100';
    default: return 'text-slate-700 dark:text-slate-200 bg-slate-100 dark:bg-slate-700';
  }
}

export function applyStudentStatusUpdate(studentsList, studentId, newStatus) {
  if (!Array.isArray(studentsList)) return [];
  return studentsList.map(s => (s.id === studentId ? {
    ...s,
    performanceStatus: newStatus,
    customData: { ...(s.customData || {}), performanceStatus: newStatus }
  } : s));
}

/**
 * Resolves an assessment's authoritative date timestamp in preferred order:
 * 1. Valid assessment.date
 * 2. Valid assessment.exam.startDate (if relation exists)
 * 3. Valid assessment.createdAt
 * Returns epoch timestamp (number) or null if no valid candidate exists.
 */
export function resolveAssessmentTimestamp(assessment) {
  if (!assessment || typeof assessment !== 'object') return null;

  const candidates = [
    assessment.date,
    assessment.exam?.startDate,
    assessment.createdAt
  ];

  for (const candidate of candidates) {
    if (candidate !== null && candidate !== undefined && candidate !== '') {
      const parsed = new Date(candidate).getTime();
      if (!isNaN(parsed) && parsed > 0) {
        return parsed;
      }
    }
  }

  return null;
}

/**
 * Computes academic grade metrics for a student from accessible assessments and grade records.
 * Deterministically chooses the latest assessment score (with stable ID tie-breaker).
 * Excludes absent/exempt records from ordinary numeric scores.
 */
export function calculateStudentGrades(studentId, assessmentsData, gradesMap) {
  let totalObtained = 0;
  let totalMax = 0;
  let lastExamScore = '-';
  const scored = [];

  if (!Array.isArray(assessmentsData) || !gradesMap || typeof gradesMap !== 'object') {
    return { avgGrade: '-', avgPerc: null, lastExamScore: '-' };
  }

  assessmentsData.forEach(assessment => {
    if (!assessment || !assessment.id) return;
    const assessmentGrades = gradesMap[assessment.id];
    if (!assessmentGrades || !Object.prototype.hasOwnProperty.call(assessmentGrades, studentId)) {
      return;
    }

    const entry = assessmentGrades[studentId];
    if (entry === undefined || entry === null || entry === '') return;

    const isObj = typeof entry === 'object' && entry !== null;
    const isAbsent = isObj && Boolean(entry.isAbsent);
    const isExempt = isObj && Boolean(entry.isExempt);

    // Absent or exempt records do not count as ordinary numeric marks
    if (isAbsent || isExempt) return;

    const numGrade = isObj ? Number(entry.marksObtained) : Number(entry);
    const numTotal = Number(assessment.totalMarks);

    // Validate that marks and maxMarks are finite numbers, and totalMarks > 0
    if (!Number.isFinite(numGrade) || !Number.isFinite(numTotal) || numTotal <= 0) {
      return;
    }

    totalObtained += numGrade;
    totalMax += numTotal;

    scored.push({ assessment, time: resolveAssessmentTimestamp(assessment) || 0, marks: numGrade, max: numTotal });
  });

  // Last exam = every subject of the latest exam (or, without an exam, everything assessed that day)
  if (scored.length > 0) {
    const latest = scored.reduce((best, x) => (
      x.time > best.time || (x.time === best.time && String(x.assessment.id).localeCompare(String(best.assessment.id)) > 0) ? x : best
    ));
    const dayOf = (time) => new Date(time).toISOString().slice(0, 10);
    const sameExam = scored.filter(x => (latest.assessment.examId
      ? x.assessment.examId === latest.assessment.examId
      : !x.assessment.examId && dayOf(x.time) === dayOf(latest.time)));
    const marks = sameExam.reduce((sum, x) => sum + x.marks, 0);
    const max = sameExam.reduce((sum, x) => sum + x.max, 0);
    lastExamScore = Math.round((marks / max) * 100);
  }

  const avgPerc = totalMax > 0 ? (totalObtained / totalMax) * 100 : null;
  let avgGrade = '-';
  if (avgPerc !== null) {
    if (avgPerc >= 90) avgGrade = 'A+';
    else if (avgPerc >= 80) avgGrade = 'A';
    else if (avgPerc >= 70) avgGrade = 'B';
    else if (avgPerc >= 60) avgGrade = 'C';
    else if (avgPerc >= 50) avgGrade = 'D';
    else avgGrade = 'F';
  }

  return {
    avgGrade,
    avgPerc,
    lastExamScore: lastExamScore !== '-' ? `${lastExamScore}%` : '-'
  };
}

/**
 * Paginates through all pages for an assessment grade endpoint to retrieve the complete grade roster.
 */
export async function fetchAllGradesForAssessment(assessmentId, fetchFn = getAssessmentGrades, extraQuery = {}) {
  let allGrades = [];
  let page = 1;
  const limit = 100;
  let hasMore = true;
  const maxPages = 50;

  while (hasMore && page <= maxPages) {
    const res = await fetchFn(assessmentId, { ...extraQuery, page, limit });
    const items = Array.isArray(res?.data) ? res.data : [];
    allGrades = allGrades.concat(items);

    const pagination = res?.pagination;
    if (pagination && typeof pagination.totalPages === 'number') {
      hasMore = page < pagination.totalPages;
    } else if (pagination && typeof pagination.hasNextPage === 'boolean') {
      hasMore = pagination.hasNextPage;
    } else {
      hasMore = items.length === limit;
    }
    page++;
  }

  return allGrades;
}

export const ATTENDANCE_LIMIT = 75;
export const SCORE_LIMIT = 50;
const SEVERITY = { excellent: 0, improving: 0, stable: 0, warning: 1, critical: 2 };

/**
 * Suggests a status from the figures: one limit missed = warning, both = critical.
 * Returns null when nothing is low. The teacher always makes the final choice.
 */
export function suggestStatus(attendancePerc, avgPerc) {
  const reasons = [];
  if (attendancePerc !== null && attendancePerc < ATTENDANCE_LIMIT) {
    reasons.push(`Attendance ${attendancePerc}% (below ${ATTENDANCE_LIMIT}%)`);
  }
  if (avgPerc !== null && avgPerc < SCORE_LIMIT) {
    reasons.push(`Overall score ${Math.floor(avgPerc * 10) / 10}% (below ${SCORE_LIMIT}%)`);
  }
  if (reasons.length === 0) return null;
  return { status: reasons.length === 2 ? 'critical' : 'warning', reason: reasons.join(', ') };
}

/**
 * Loads every page of attendance sessions, so a full year is counted and not just the latest 100.
 */
export async function fetchAllAttendanceSessions(query, fetchFn = listAttendanceSessions) {
  let all = [];
  const limit = 100;
  for (let page = 1; page <= 50; page++) {
    const res = await fetchFn({ ...query, page, limit });
    const items = Array.isArray(res?.data) ? res.data : (Array.isArray(res) ? res : []);
    all = all.concat(items);
    const totalPages = res?.pagination?.totalPages;
    if (typeof totalPages === 'number' ? page >= totalPages : items.length < limit) break;
  }
  return all;
}

/**
 * BUG-PERF-006: Pure helper to compute class average percentage and letter grade.
 * - Includes only students with finite numeric avgPerc (excluding null, undefined, NaN, Infinity).
 * - Excludes students with no applicable numeric marks (e.g. absent/exempt-only).
 * - Computes the arithmetic mean of individual student percentages.
 * - Returns { classAvgPerc: null, classAvgGrade: '-' } when no applicable students exist.
 * - Returns { classAvgPerc: 0, classAvgGrade: 'F' } when valid average is exactly 0.
 * - Standard academic grade boundaries: >=90 A+, >=80 A, >=70 B, >=60 C, >=50 D, <50 F.
 * - Rounds arithmetic mean to 1 decimal place matching percentage display precision.
 */
export function calculateClassAverageMetrics(processedStudents) {
  if (!Array.isArray(processedStudents) || processedStudents.length === 0) {
    return { classAvgPerc: null, classAvgGrade: '-' };
  }

  const scoredStudents = processedStudents.filter(
    s => s && s.avgPerc !== null && s.avgPerc !== undefined && typeof s.avgPerc === 'number' && Number.isFinite(s.avgPerc)
  );

  if (scoredStudents.length === 0) {
    return { classAvgPerc: null, classAvgGrade: '-' };
  }

  const total = scoredStudents.reduce((sum, s) => sum + s.avgPerc, 0);
  const rawAvg = total / scoredStudents.length;
  const classAvgPerc = Number(rawAvg.toFixed(1));

  let classAvgGrade = 'F';
  if (classAvgPerc >= 90) classAvgGrade = 'A+';
  else if (classAvgPerc >= 80) classAvgGrade = 'A';
  else if (classAvgPerc >= 70) classAvgGrade = 'B';
  else if (classAvgPerc >= 60) classAvgGrade = 'C';
  else if (classAvgPerc >= 50) classAvgGrade = 'D';
  else classAvgGrade = 'F';

  return { classAvgPerc, classAvgGrade };
}

function formatUnitDisplay(unit) {
  if (!unit) return '';
  const className = (unit.className || unit.name || '').toString().trim();
  const secName = (unit.sectionName || unit.section || '').toString().replace(/^(section|sec)\s+/i, '').trim();
  if (className && secName) {
    return `${className} - ${secName}`;
  }
  return unit.label || className;
}

export default function PerformanceTracking() {
  const { userProfile } = useAuth();
  const {
    canEdit,
    isSuperAdmin,
    isSchoolAdmin,
    isUnrestricted,
    systemRole
  } = usePermissions();
  const hasEditPermission = canEdit('performance'); // change a student's performance status
  const normalizedRole = String(systemRole || userProfile?.systemRole || userProfile?.role || '').toUpperCase();
  const isAdminActor = Boolean(
    isSuperAdmin ||
    isSchoolAdmin ||
    isUnrestricted ||
    ['SUPER_ADMIN', 'SCHOOL_ADMIN', 'PRINCIPAL', 'ADMIN'].includes(normalizedRole) ||
    userProfile?.loginPanel === 'admin'
  );
  const schoolId = userProfile?.schoolId;

  const [allUnits, setAllUnits] = useState([]);
  const [scopeLoading, setScopeLoading] = useState(true);
  const [selectedUnitKey, setSelectedUnitKey] = useState('');

  useEffect(() => {
    if (!schoolId) {
      setAllUnits([]);
      setScopeLoading(false);
      return undefined;
    }
    let isCancelled = false;
    setScopeLoading(true);
    listMyClasses()
      .then((res) => {
        if (isCancelled) return;
        const rawClasses = Array.isArray(res?.data) ? res.data : (Array.isArray(res) ? res : []);
        const flattened = flattenClassesWithSections(rawClasses).map((u) => ({
          ...u,
          isClassTeacher: Boolean(u.rawSection ? u.rawSection.isClassTeacher : u.rawClass?.isClassTeacher)
        }));
        setAllUnits(flattened);
      })
      .catch((err) => {
        console.error('Error fetching assigned classes for performance tracking:', err);
        if (!isCancelled) setAllUnits([]);
      })
      .finally(() => {
        if (!isCancelled) setScopeLoading(false);
      });
    return () => {
      isCancelled = true;
    };
  }, [schoolId]);

  const units = isAdminActor ? allUnits : allUnits.filter((u) => u.isClassTeacher === true);
  const unit = units.find((u) => u.key === selectedUnitKey) || units[0] || null;
  const classId = scopeLoading ? null : (unit?.classId || null);
  const sectionId = scopeLoading ? null : (unit?.sectionId || null);
  const currentUnitKey = unit?.key || '';

  const [searchTerm, setSearchTerm] = useState('');
  const [students, setStudents] = useState([]);
  const [attendanceData, setAttendanceData] = useState([]);
  const [assessmentsData, setAssessmentsData] = useState([]);
  const [gradesMap, setGradesMap] = useState({});
  const [loading, setLoading] = useState(true);
  const [updatingId, setUpdatingId] = useState(null);
  const [partialError, setPartialError] = useState(false);

  const [showExportModal, setShowExportModal] = useState(false);
  const [exportFileName, setExportFileName] = useState('');

  const mountedRef = useRef(true);
  const currentUnitKeyRef = useRef(currentUnitKey);

  const availableFieldsList = [
    { key: 'admissionNo', label: 'Admission No' },
    { key: 'studentName', label: 'Student Name' },
    { key: 'attendance', label: 'Attendance %' },
    { key: 'lastExam', label: 'Last Exam Score' },
    { key: 'grade', label: 'Overall Grade' },
    { key: 'status', label: 'Trend Status' },
  ];

  const [selectedFields, setSelectedFields] = useState(() => {
    const init = {};
    [
      'admissionNo', 'studentName', 'attendance',
      'lastExam', 'grade', 'status'
    ].forEach(k => { init[k] = true; });
    return init;
  });

  const handleFieldToggle = (fieldKey) => {
    setSelectedFields(prev => ({ ...prev, [fieldKey]: !prev[fieldKey] }));
  };

  const handleSelectAll = (selectVal) => {
    const updated = {};
    availableFieldsList.forEach(field => {
      updated[field.key] = selectVal;
    });
    setSelectedFields(updated);
  };

  const handleExport = () => {
    const activeFields = Object.keys(selectedFields).filter(k => selectedFields[k]);
    if (activeFields.length === 0) {
      toast.error('Please select at least one column to export.');
      return;
    }
    if (processedStudents.length === 0) {
      toast.error('No student data available to export.');
      return;
    }
    try {
      const exportData = processedStudents.map((student, index) => {
        const row = { 'S.No': index + 1 };
        availableFieldsList.forEach(field => {
          if (!selectedFields[field.key]) return;
          if (field.key === 'admissionNo') row[field.label] = student.admissionNumber || '';
          if (field.key === 'studentName') row[field.label] = `${student.firstName} ${student.lastName}`;
          if (field.key === 'attendance') row[field.label] = student.attendancePerc === null ? '-' : `${student.attendancePerc}%`;
          if (field.key === 'lastExam') row[field.label] = student.lastExamScore;
          if (field.key === 'grade') row[field.label] = student.avgGrade;
          if (field.key === 'status') row[field.label] = student.status ? student.status.charAt(0).toUpperCase() + student.status.slice(1) : 'Not set';
        });
        return row;
      });

      const ws = XLSX.utils.json_to_sheet(exportData);
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, ws, 'Performance');
      XLSX.writeFile(wb, 'Student_Performance_Report.xlsx');
      setShowExportModal(false);
      toast.success('Performance report exported successfully!');
    } catch (error) {
      console.error('Export error:', error);
      toast.error('Failed to export report.');
    }
  };

  const fetchPerformanceData = async (targetClassId, targetSectionId, targetUnitKey) => {
    setPartialError(false);
    const scopeQuery = !isAdminActor ? { classTeacherOnly: 'true' } : {};
    try {
      const res = await listAssessments({
        classId: targetClassId,
        ...(targetSectionId ? { sectionId: targetSectionId } : {}),
        ...scopeQuery,
        limit: 100
      });
      const assessments = res?.data || [];

      if (!mountedRef.current || currentUnitKeyRef.current !== targetUnitKey) return;

      let hasPartialFailure = false;
      const gradesResults = await Promise.all(
        assessments.map(async (a) => {
          try {
            const grades = await fetchAllGradesForAssessment(a.id, getAssessmentGrades, {
              ...(targetSectionId ? { sectionId: targetSectionId } : {}),
              ...scopeQuery
            });
            return { assessmentId: a.id, grades, failed: false };
          } catch (err) {
            console.warn(`[PerformanceTracking] Failed to load grades for assessment ${a.id}:`, err?.message || err);
            hasPartialFailure = true;
            return { assessmentId: a.id, grades: null, failed: true };
          }
        })
      );

      if (!mountedRef.current || currentUnitKeyRef.current !== targetUnitKey) return;

      if (hasPartialFailure) {
        setPartialError(true);
        toast.error("Some assessment records could not be retrieved. Displayed data may be partial.");
      }

      const map = {};
      const successfulAssessments = [];

      gradesResults.forEach(({ assessmentId, grades, failed }) => {
        if (failed || !Array.isArray(grades)) return;

        const matchingAssessment = assessments.find(a => a.id === assessmentId);
        if (matchingAssessment) {
          successfulAssessments.push(matchingAssessment);
        }

        map[assessmentId] = {};
        grades.forEach(g => {
          if (g && g.studentId) {
            if (g.isAbsent || g.isExempt) {
              map[assessmentId][g.studentId] = {
                isAbsent: Boolean(g.isAbsent),
                isExempt: Boolean(g.isExempt),
                marksObtained: null
              };
            } else if (g.marksObtained !== undefined && g.marksObtained !== null && g.marksObtained !== '') {
              const num = Number(g.marksObtained);
              if (Number.isFinite(num)) {
                map[assessmentId][g.studentId] = {
                  isAbsent: false,
                  isExempt: false,
                  marksObtained: num
                };
              }
            }
          }
        });
      });

      setAssessmentsData(successfulAssessments);
      setGradesMap(map);
    } catch (error) {
      if (mountedRef.current && currentUnitKeyRef.current === targetUnitKey) {
        console.error("Error fetching performance assessment data:", error);
        toast.error("Failed to load performance assessment data.");
      }
    }
  };

  const fetchAttendanceData = async (targetClassId, targetSectionId, targetUnitKey) => {
    const scopeQuery = !isAdminActor ? { classTeacherOnly: 'true' } : {};
    try {
      const rawSessions = await fetchAllAttendanceSessions({
        classId: targetClassId,
        ...(targetSectionId ? { sectionId: targetSectionId } : {}),
        includeRecords: true,
        ...scopeQuery
      });
      if (!mountedRef.current || currentUnitKeyRef.current !== targetUnitKey) return;
      const sessions = rawSessions.filter(s => targetSectionId ? s.sectionId === targetSectionId : true);
      const detailedSessions = await Promise.all(
        sessions.map(async (s) => {
          if (s.records && s.records.length > 0) return s;
          try {
            const det = await getAttendanceSession(s.id, scopeQuery);
            return det?.data || det?.session || det || s;
          } catch {
            return s;
          }
        })
      );
      if (!mountedRef.current || currentUnitKeyRef.current !== targetUnitKey) return;
      const formatted = detailedSessions.map(s => {
        const recs = {};
        (s.records || []).forEach(r => {
          if (r.studentId) recs[r.studentId] = r.status;
        });
        return { id: s.id, date: s.date, records: recs };
      });
      setAttendanceData(formatted);
    } catch (err) {
      console.error('Error fetching attendance in PerformanceTracking:', err);
      if (mountedRef.current && currentUnitKeyRef.current === targetUnitKey) {
        setAttendanceData([]);
      }
    }
  };

  const fetchStudentsData = async (targetClassId, targetSectionId, targetUnitKey) => {
    const scopeQuery = !isAdminActor ? { classTeacherOnly: 'true' } : {};
    try {
      const res = await listStudents({
        classId: targetClassId,
        ...(targetSectionId ? { sectionId: targetSectionId } : {}),
        ...scopeQuery,
        limit: 100
      });
      if (!mountedRef.current || currentUnitKeyRef.current !== targetUnitKey) return;
      const studentList = Array.isArray(res?.data) ? res.data : (Array.isArray(res) ? res : []);
      setStudents(studentList);
    } catch (err) {
      console.error('Error fetching students in PerformanceTracking:', err);
      if (mountedRef.current && currentUnitKeyRef.current === targetUnitKey) {
        toast.error("Failed to load student roster.");
        setStudents([]);
      }
    }
  };

  useEffect(() => {
    mountedRef.current = true;
    currentUnitKeyRef.current = currentUnitKey;

    if (!schoolId || scopeLoading) {
      return undefined;
    }

    // Always clear previous class/section data on unit switch or when unassigned
    setStudents([]);
    setAttendanceData([]);
    setAssessmentsData([]);
    setGradesMap({});
    setSearchTerm('');
    setPartialError(false);

    if (!classId) {
      setLoading(false);
      return undefined;
    }

    setLoading(true);

    const loadAllClassData = async (targetClassId, targetSectionId, targetUnitKey) => {
      try {
        await Promise.allSettled([
          fetchPerformanceData(targetClassId, targetSectionId, targetUnitKey),
          fetchStudentsData(targetClassId, targetSectionId, targetUnitKey),
          fetchAttendanceData(targetClassId, targetSectionId, targetUnitKey)
        ]);
      } finally {
        if (mountedRef.current && currentUnitKeyRef.current === targetUnitKey) {
          setLoading(false);
        }
      }
    };

    loadAllClassData(classId, sectionId, currentUnitKey);

    return () => {
      mountedRef.current = false;
    };
  }, [schoolId, classId, sectionId, currentUnitKey, scopeLoading, isAdminActor]); // eslint-disable-line react-hooks/exhaustive-deps

  // Calculate dynamic metrics for each student
  const processedStudents = students.map(student => {
    // 1. Calculate Attendance
    let present = 0, total = 0;
    attendanceData.forEach(day => {
      if (day.records && day.records[student.id]) {
        total++;
        if (day.records[student.id] === 'Present' || day.records[student.id] === 'Late') {
          present++;
        }
      }
    });
    const attendancePerc = total > 0 ? Math.round((present / total) * 100) : null;

    // 2. Calculate Grades
    const { avgGrade, avgPerc, lastExamScore } = calculateStudentGrades(student.id, assessmentsData, gradesMap);

    return {
      ...student,
      attendancePerc,
      avgGrade,
      avgPerc,
      lastExamScore,
      status: student.customData?.performanceStatus || student.performanceStatus || ''
    };
  });

  const filteredStudents = processedStudents.filter(s =>
    `${s.firstName} ${s.lastName}`.toLowerCase().includes(searchTerm.toLowerCase()) ||
    s.admissionNumber?.toLowerCase().includes(searchTerm.toLowerCase())
  );

  // Summary Metrics
  const { classAvgPerc, classAvgGrade } = calculateClassAverageMetrics(processedStudents);

  const atRiskCount = processedStudents.filter(s => s.status === 'warning' || s.status === 'critical' || (s.avgPerc !== null && s.avgPerc < 50)).length;

  const markedStudents = processedStudents.filter(s => s.attendancePerc !== null);
  const classAvgAttendance = markedStudents.length > 0
    ? Math.round(markedStudents.reduce((sum, s) => sum + s.attendancePerc, 0) / markedStudents.length)
    : null;


  const canEditSelectedSection = hasEditPermission && (isAdminActor || Boolean(unit?.isClassTeacher));
  const canEditStudentStatus = (student) =>
    canEditSelectedSection && (!sectionId || !student?.sectionId || student.sectionId === sectionId);

  const [pendingChange, setPendingChange] = useState(null); // { student, status, remark }
  const needsRemark = ['warning', 'critical'].includes(pendingChange?.status);

  const confirmStatusChange = async () => {
    const { student, status, remark } = pendingChange;
    setPendingChange(null);
    await handleStatusChange(student.id, status, remark.trim());
  };

  const handleStatusChange = async (studentId, newStatus, remark = '') => {
    const targetStudent = students.find(s => s.id === studentId);
    if (!canEditSelectedSection || (targetStudent && !canEditStudentStatus(targetStudent))) return;
    if (updatingId === studentId) return;
    setUpdatingId(studentId);
    try {
      const res = await updateStudentPerformanceStatus(studentId, newStatus, remark);
      const saved = res?.data?.customData || { performanceRemark: remark };
      setStudents(prev => applyStudentStatusUpdate(prev, studentId, newStatus)
        .map(s => (s.id === studentId ? { ...s, customData: { ...s.customData, ...saved } } : s)));
      notifyDataChanged('students');
      notifyDataChanged('performance');
      toast.success("Status updated");
    } catch (error) {
      toast.error(error?.message || "Failed to update status");
    } finally {
      setUpdatingId(null);
    }
  };

  const getStatusColor = (status) => getStatusColorClass(status);

  const getGradeColor = (grade) => {
    if (grade.includes('A')) return 'text-green-600';
    if (grade.includes('B')) return 'text-blue-600';
    if (grade.includes('C')) return 'text-amber-600';
    if (grade === '-') return 'text-slate-400 dark:text-slate-300';
    return 'text-red-600';
  };

  if (scopeLoading || (Boolean(classId) && loading)) {
    return (
      <div className="flex justify-center items-center h-[80vh]">
        <div className="h-8 w-8 animate-spin rounded-full border-4 border-primary-600 border-t-transparent"></div>
      </div>
    );
  }

  return (
    <div className="p-4 md:p-8 max-w-7xl mx-auto h-full flex flex-col">
      <div className="mb-8 shrink-0 flex flex-col sm:flex-row justify-between items-start sm:items-end gap-4">
        <div>
          <h1 className="text-3xl font-bold text-slate-900 dark:text-white flex items-center gap-3">
            <LuTrendingUp className="text-primary-600" /> Student Performance
          </h1>
          <p className="text-slate-500 dark:text-slate-400 mt-1">Track academic progress and attendance trends dynamically.</p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          {units.length > 0 && (
            <div className="relative">
              <LuUsers className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 dark:text-slate-300 pointer-events-none" size={16} />
              <select
                value={unit?.key || ''}
                onChange={(e) => setSelectedUnitKey(e.target.value)}
                aria-label="Class / Section"
                className="pl-9 pr-8 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm font-bold text-slate-900 dark:text-white focus:ring-2 focus:ring-primary-500 focus:outline-none cursor-pointer"
              >
                {units.map((u) => (
                  <option key={u.key} value={u.key}>{formatUnitDisplay(u)}</option>
                ))}
              </select>
            </div>
          )}
          {units.length > 0 && (
            <button
              onClick={() => {
                if (students.length === 0) {
                  toast.error("No student data available to export.");
                  return;
                }
                setExportFileName('Student_Performance_Report');
                setShowExportModal(true);
              }}
              className="inline-flex items-center gap-2 px-4 py-2.5 bg-primary-600 text-white rounded-xl text-sm font-bold hover:bg-primary-700 shadow-md shadow-primary-600/10 transition-all active:scale-[0.98]"
            >
              <LuDownload size={18} /> Export
            </button>
          )}
        </div>
      </div>

      {!isAdminActor && units.length === 0 ? (
        <div className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-700 shadow-sm p-12 text-center my-4">
          <LuUsers className="mx-auto text-slate-400 dark:text-slate-500 mb-3" size={40} />
          <p className="text-base font-semibold text-slate-700 dark:text-slate-200">
            Student performance is available for class teachers only.
          </p>
        </div>
      ) : (
        <>

          {partialError && (
            <div className="mb-6 p-4 rounded-2xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 text-amber-800 dark:text-amber-200 text-sm flex items-center gap-3 shrink-0">
              <span className="font-bold">Notice:</span>
              <span>Some assessment records could not be retrieved. Displayed performance metrics reflect currently accessible assessments.</span>
            </div>
          )}

          <div className="grid grid-cols-1 md:grid-cols-4 gap-6 mb-8 shrink-0">
            <div className="bg-white dark:bg-slate-900 p-6 rounded-3xl border border-slate-200 dark:border-slate-700 shadow-sm col-span-1 md:col-span-2 flex items-center gap-6">
              <div className="w-16 h-16 rounded-2xl bg-purple-50 text-purple-600 flex items-center justify-center shrink-0">
                <LuAward size={32} />
              </div>
              <div>
                <p className="text-sm font-bold text-slate-500 dark:text-slate-400">Class Average</p>
                <div className="flex items-baseline gap-2 mt-1">
                  <span className="text-3xl font-black text-slate-900 dark:text-white">{classAvgGrade}</span>
                  <span className="text-sm font-semibold text-slate-500 dark:text-slate-400">
                    {classAvgPerc !== null && Number.isFinite(classAvgPerc) ? `${classAvgPerc.toFixed(1)}%` : 'No data'}
                  </span>
                </div>
              </div>
            </div>
            <div className="bg-white dark:bg-slate-900 p-6 rounded-3xl border border-slate-200 dark:border-slate-700 shadow-sm flex flex-col justify-center">
              <p className="text-sm font-bold text-slate-500 dark:text-slate-400 mb-1">Students at Risk</p>
              <span className="text-3xl font-black text-red-600">{atRiskCount}</span>
            </div>
            <div className="bg-white dark:bg-slate-900 p-6 rounded-3xl border border-slate-200 dark:border-slate-700 shadow-sm flex flex-col justify-center">
              <p className="text-sm font-bold text-slate-500 dark:text-slate-400 mb-1">Avg Attendance</p>
              <span className="text-3xl font-black text-slate-900 dark:text-white">{classAvgAttendance === null ? '-' : `${classAvgAttendance}%`}</span>
            </div>
          </div>

          <div className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-700 shadow-sm flex flex-col flex-1 min-h-0 overflow-hidden">
            <div className="p-6 border-b border-slate-100 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-800/50 flex gap-4 shrink-0">
              <div className="relative flex-1 max-w-md">
                <LuSearch className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 dark:text-slate-300" size={20} />
                <input
                  type="text"
                  placeholder="Search students..."
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  className="w-full pl-10 pr-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 focus:ring-2 focus:ring-primary-500 bg-white dark:bg-slate-900"
                />
              </div>
            </div>

            <div className="flex-1 overflow-auto">
              <table className="w-full text-left border-collapse min-w-[800px]">
                <thead className="sticky top-0 bg-white dark:bg-slate-900 shadow-sm z-10">
                  <tr className="bg-slate-50 dark:bg-slate-800 text-slate-600 dark:text-slate-300 text-sm border-b border-slate-200 dark:border-slate-700">
                    <th className="p-4 font-bold pl-6">Student Name</th>
                    <th className="p-4 font-bold text-center">Attendance %</th>
                    <th className="p-4 font-bold text-center">Last Exam Score</th>
                    <th className="p-4 font-bold text-center">Overall Grade</th>
                    <th className="p-4 font-bold pr-6 text-right">Trend Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredStudents.map((student) => (
                    <tr key={student.id} className="hover:bg-slate-50/50 transition-colors group">
                      <td className="p-4 pl-6">
                        <p className="font-bold text-slate-900 dark:text-white group-hover:text-primary-600 transition-colors">{student.firstName} {student.lastName}</p>
                        <p className="text-xs text-slate-400 dark:text-slate-300 font-semibold">{student.admissionNumber}</p>
                      </td>
                      <td className="p-4 text-center">
                        <span className={`font-bold ${student.attendancePerc !== null && student.attendancePerc < 75 ? 'text-red-600' : 'text-slate-700 dark:text-slate-200'}`}>
                          {student.attendancePerc === null ? '-' : `${student.attendancePerc}%`}
                        </span>
                      </td>
                      <td className="p-4 text-center">
                        <span className="font-bold text-slate-700 dark:text-slate-200">{student.lastExamScore}</span>
                      </td>
                      <td className="p-4 text-center">
                        <span className={`text-lg font-black ${getGradeColor(student.avgGrade)}`}>
                          {student.avgGrade}
                        </span>
                      </td>
                      <td className="p-4 pr-6 text-right"><div className="flex flex-col items-end gap-1">
                        <select
                          disabled={!canEditStudentStatus(student) || updatingId === student.id}
                          title={canEditStudentStatus(student) ? undefined : 'View only - only the assigned class teacher can edit'}
                          value={student.status}
                          onChange={(e) => setPendingChange({ student, status: e.target.value, remark: '' })}
                          className={`px-3 py-1.5 rounded-lg text-xs font-bold uppercase tracking-wider border-0 appearance-none text-center ${canEditStudentStatus(student) ? 'cursor-pointer' : 'cursor-not-allowed opacity-80'} ${getStatusColor(student.status)}`}
                          style={{ textAlignLast: 'center' }}
                        >
                          <option value="" disabled>Not set</option>
                          <option value="excellent">Excellent</option>
                          <option value="improving">Improving</option>
                          <option value="stable">Stable</option>
                          <option value="warning">Warning</option>
                          <option value="critical">Critical</option>
                        </select>
                        {(() => {
                          const hint = suggestStatus(student.attendancePerc, student.avgPerc);
                          if (!hint || !canEditStudentStatus(student) || (SEVERITY[student.status] ?? 0) >= SEVERITY[hint.status]) return null;
                          return (
                            <button
                              type="button"
                              title={hint.reason}
                              onClick={() => setPendingChange({ student, status: hint.status, remark: hint.reason })}
                              className="text-xs font-semibold text-primary-600 underline"
                            >
                              Suggested: {hint.status === 'critical' ? 'Critical' : 'Warning'}
                            </button>
                          );
                        })()}
                        {student.customData?.performanceRemark && (
                          <p className="text-xs text-slate-500 dark:text-slate-400 max-w-[220px] break-words">{student.customData.performanceRemark}</p>
                        )}
                        {student.customData?.performanceUpdatedAt && (
                          <p className="text-[10px] text-slate-400">
                            {student.customData.performanceUpdatedBy ? `${student.customData.performanceUpdatedBy}, ` : ''}
                            {new Date(student.customData.performanceUpdatedAt).toLocaleDateString('en-GB')}
                          </p>
                        )}
                        {student.customData?.performanceHistory?.length > 0 && (
                          <details className="max-w-[220px] text-right">
                            <summary className="cursor-pointer text-xs font-semibold text-primary-600">
                              History ({student.customData.performanceHistory.length})
                            </summary>
                            <div className="mt-2 max-h-48 overflow-y-auto">
                              <PerformanceHistory history={student.customData.performanceHistory} />
                            </div>
                          </details>
                        )}
                      </div></td>
                    </tr>
                  ))}
                  {filteredStudents.length === 0 && (
                    <tr>
                      <td colSpan="5" className="text-center py-12 text-slate-500 dark:text-slate-400 font-medium">No students found.</td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}

      {/* Export Field Selector Modal */}
      {showExportModal && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm z-[999] flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 rounded-3xl max-w-2xl w-full shadow-2xl border border-slate-100 dark:border-slate-800 overflow-hidden transform transition-all flex flex-col max-h-[85vh]">
            {/* Modal Header */}
            <div className="p-6 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between">
              <div>
                <h3 className="text-xl font-bold text-slate-900 dark:text-white">Export Performance Report</h3>
                <p className="text-slate-500 dark:text-slate-400 text-xs mt-0.5 font-medium">Select columns to include in the exported Excel spreadsheet</p>
              </div>
              <button
                onClick={() => setShowExportModal(false)}
                className="p-1.5 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-400 dark:text-slate-300 hover:text-slate-600 dark:hover:text-slate-300 rounded-xl transition-colors"
              >
                <LuX size={20} />
              </button>
            </div>

            {/* Modal Body */}
            <div className="p-6 overflow-y-auto custom-scrollbar flex-1 space-y-6">
              {/* File Name Input */}
              <div className="space-y-1.5 pb-3 border-b border-slate-100 dark:border-slate-800">
                <label className="block text-xs font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider">File Name</label>
                <div className="relative">
                  <input
                    type="text"
                    placeholder="e.g. Student_Performance_Report"
                    value={exportFileName}
                    onChange={(e) => setExportFileName(e.target.value)}
                    className="w-full px-4 py-2 border border-slate-200 dark:border-slate-700 rounded-xl focus:ring-2 focus:ring-primary-500 focus:border-primary-500 outline-none text-sm font-semibold"
                  />
                  <span className="absolute right-4 top-2.5 text-xs text-slate-400 dark:text-slate-300 font-bold font-mono select-none">.xlsx</span>
                </div>
              </div>

              {/* Select All / Deselect All Controls */}
              <div className="flex gap-3">
                <button
                  type="button"
                  onClick={() => handleSelectAll(true)}
                  className="px-3 py-1.5 text-xs font-bold bg-primary-50 text-primary-700 hover:bg-primary-100 dark:hover:bg-slate-700 rounded-lg transition-colors"
                >
                  Select All
                </button>
                <button
                  type="button"
                  onClick={() => handleSelectAll(false)}
                  className="px-3 py-1.5 text-xs font-bold bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 rounded-lg border border-slate-200 dark:border-slate-700 transition-colors"
                >
                  Deselect All
                </button>
              </div>

              {/* Checkbox Grid */}
              <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3">
                {availableFieldsList.map((field) => (
                  <label
                    key={field.key}
                    className="flex items-center gap-3 p-3 rounded-xl border border-slate-200 dark:border-slate-700 hover:bg-slate-50/50 cursor-pointer select-none transition-colors"
                  >
                    <input
                      type="checkbox"
                      checked={selectedFields[field.key]}
                      onChange={() => handleFieldToggle(field.key)}
                      className="rounded text-primary-600 focus:ring-primary-500 h-4 w-4"
                    />
                    <span className="text-sm font-semibold text-slate-700 dark:text-slate-200">{field.label}</span>
                  </label>
                ))}
              </div>
            </div>

            {/* Modal Footer */}
            <div className="p-6 border-t border-slate-100 dark:border-slate-800 bg-slate-50 dark:bg-slate-800 flex items-center justify-end gap-3 shrink-0">
              <button
                type="button"
                onClick={() => setShowExportModal(false)}
                className="px-4 py-2 border border-slate-200 dark:border-slate-700 hover:bg-white dark:hover:bg-slate-800 rounded-xl text-sm font-bold text-slate-700 dark:text-slate-200 transition-colors"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleExport}
                className="px-5 py-2 bg-primary-600 hover:bg-primary-700 text-white rounded-xl text-sm font-bold shadow-sm transition-colors flex items-center gap-2"
              >
                <LuFileDown size={18} />
                Generate Sheet
              </button>
            </div>
          </div>
        </div>
      )}
      {pendingChange && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div role="dialog" aria-modal="true" aria-label="Confirm status change" className="w-full max-w-md rounded-2xl bg-white dark:bg-slate-900 p-6 shadow-xl">
            <h3 className="text-lg font-bold text-slate-900 dark:text-white">
              {pendingChange.student.firstName} {pendingChange.student.lastName}: mark as <span className="capitalize">{pendingChange.status}</span>?
            </h3>
            <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">Linked parents will be notified and can see this remark.</p>
            <label className="block text-sm font-bold mt-4 mb-1 text-slate-700 dark:text-slate-200">
              Remark {needsRemark ? '(required)' : '(optional)'}
            </label>
            <textarea
              autoFocus
              rows={3}
              maxLength={500}
              value={pendingChange.remark}
              onChange={(e) => setPendingChange({ ...pendingChange, remark: e.target.value })}
              className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-3 text-sm"
            />
            <div className="mt-4 flex justify-end gap-2">
              <button type="button" onClick={() => setPendingChange(null)} className="px-4 py-2 rounded-xl text-sm font-bold text-slate-600 dark:text-slate-300">Cancel</button>
              <button
                type="button"
                onClick={confirmStatusChange}
                disabled={needsRemark && !pendingChange.remark.trim()}
                className="px-4 py-2 rounded-xl bg-primary-600 text-white text-sm font-bold disabled:opacity-50"
              >
                Confirm
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

