import React, { useState, useEffect, useCallback } from 'react';
import { useAuth } from '../../context/AuthContext';
import { getClass, listClasses, listMyClasses } from '../../api/classes';
import { listStudents } from '../../api/students';
import { listAttendanceSessions, getAttendanceSession } from '../../api/attendance';
import { listRoutes } from '../../api/transport';
import { LuUsers as Users, LuSearch as Search, LuGraduationCap as GraduationCap, LuCircleCheck as CheckCircle2, LuBus, LuUserCheck, LuUserX, LuUser, LuUserRound, LuFileDown, LuX } from 'react-icons/lu';
import * as XLSX from 'xlsx';
import toast from 'react-hot-toast';
import { useNavigate } from 'react-router-dom';
import { isMale, isFemale, normalizeGender } from '../../utils/genderUtils';
import { formatClassSection, getSectionName, flattenClassesWithSections } from '../../utils/classSorting';
import { useLiveDataRefresh } from '../../hooks/useLiveDataRefresh';
import AiDailyBriefing from '../../components/AiDailyBriefing';
import { getMyTimetable } from '../../api/timetables';
import { getMySubstitutionClasses } from '../../api/substitution';
import { getLocalTodayIso, formatTime12hr } from '../../utils/substitutionUi';

export default function ClassRoster() {
  const { userProfile } = useAuth();
  const schoolId = userProfile?.schoolId;
  const [classId, setClassId] = useState(null);
  const [sectionId, setSectionId] = useState(null);
  const [classList, setClassList] = useState([]);
  const [classListReady, setClassListReady] = useState(false); // true once the in-charge classes have been resolved
  // Today's real timetable, used so the AI briefing never guesses about today's classes
  const [todaySchedule, setTodaySchedule] = useState(null); // null = not loaded yet

  const navigate = useNavigate();

  useEffect(() => {
    if (!schoolId) return;
    let isMounted = true;

    // Class Dashboard is only for CLASS TEACHERS: list just the classes/sections where this staff is
    // class in-charge (subject-only classes are viewed from Attendance). The backend falls back to the
    // normal scope when the teacher has no in-charge class, so we filter on the isClassTeacher flag here.
    const isInCharge = (u) => {
      const secFlag = u.rawSection?.isClassTeacher;
      if (typeof secFlag === 'boolean') return secFlag;
      return Boolean(u.rawClass?.isClassTeacher);
    };

    listMyClasses({ classTeacherOnly: true })
      .then(res => {
        if (!isMounted) return;
        const classes = Array.isArray(res?.data) ? res.data : (Array.isArray(res) ? res : []);
        const inChargeUnits = flattenClassesWithSections(classes).filter(isInCharge);
        const inChargeKeys = new Set(inChargeUnits.map(u => u.key));
        // Keep only in-charge sections inside each class so subject-only sections are never listed
        const inChargeClasses = classes
          .map(c => {
            const secs = Array.isArray(c.sections) ? c.sections.filter(sec => inChargeKeys.has(`${c.id}:${sec?.id}`)) : [];
            return Array.isArray(c.sections) && c.sections.length > 0 ? { ...c, sections: secs } : c;
          })
          .filter(c => !Array.isArray(c.sections) || c.sections.length === 0
            ? inChargeKeys.has(c.id) || inChargeKeys.has(`${c.id}:all`) || Boolean(c.isClassTeacher)
            : c.sections.length > 0);
        setClassList(inChargeClasses);
        if (inChargeUnits.length > 0) {
          const initial = inChargeUnits[0];
          setClassId(initial.classId);
          setSectionId(initial.sectionId || null);
        } else {
          setClassId(null);
          setSectionId(null);
        }
      })
      .catch(err => {
        console.error('Error fetching teacher classes list in ClassRoster:', err);
        if (isMounted) {
          setClassList([]);
          setClassId(null);
          setSectionId(null);
        }
      })
      .finally(() => {
        if (isMounted) setClassListReady(true);
      });

    return () => {
      isMounted = false;
    };
  }, [schoolId, userProfile?.assignedClassId]);

  // Load today's timetable (teaching periods + class periods) for the AI briefing
  useEffect(() => {
    if (!schoolId) return;
    let isMounted = true;
    const todayName = new Date().toLocaleDateString('en-US', { weekday: 'long' });
    const toText = (p) => {
      const subject = p.subjectName || (typeof p.subject === 'object' && p.subject !== null ? (p.subject.name || '') : (p.subject || 'Subject'));
      const cls = p.className || (typeof p.class === 'object' && p.class !== null ? (p.class.name || '') : (p.class || ''));
      const sec = p.sectionName || (typeof p.section === 'object' && p.section !== null ? (p.section.name || '') : (p.section || ''));
      const label = [cls, sec].filter(Boolean).join('-');
      const time = p.startTime && p.endTime ? `${p.startTime}-${p.endTime}` : (p.time || '');
      return [subject, label, time].filter(Boolean).join(' | ');
    };
    getMyTimetable()
      .then(res => {
        if (!isMounted) return;
        const data = res?.data || {};
        const teaching = data.subjectSchedule?.[todayName] || [];
        const classPeriods = data.classSchedule?.[todayName] || [];
        setTodaySchedule({
          dayName: todayName,
          teachingPeriods: teaching.map(toText),
          classPeriods: classPeriods.map(toText)
        });
      })
      .catch(err => {
        console.error('Error fetching timetable for AI briefing in ClassRoster:', err);
        if (isMounted) setTodaySchedule({ dayName: todayName, teachingPeriods: [], classPeriods: [], unavailable: true });
      });
    return () => {
      isMounted = false;
    };
  }, [schoolId]);

  const [classDetails, setClassDetails] = useState(null);
  const [students, setStudents] = useState([]);
  const [loading, setLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState('');

  // New States for Dashboard
  const [transportRoutes, setTransportRoutes] = useState([]);
  const [attendanceRecords, setAttendanceRecords] = useState({});
  const [todayDate] = useState(new Date().toISOString().split('T')[0]); // YYYY-MM-DD
  const [todaySubstitutions, setTodaySubstitutions] = useState([]);

  const [showExportModal, setShowExportModal] = useState(false);
  const [exportFileName, setExportFileName] = useState('');
  const [selectedFields, setSelectedFields] = useState({
    admissionNumber: true,
    firstName: true,
    lastName: true,
    rollNumber: true,
    gender: true,
    dob: true,
    email: true,
    phone: true,
    address: true,
    guardianName: true,
    guardianPhone: true,
    bloodGroup: true
  });

  const availableFieldsList = [
    { key: 'admissionNumber', label: 'Admission Number' },
    { key: 'firstName', label: 'First Name' },
    { key: 'lastName', label: 'Last Name' },
    { key: 'rollNumber', label: 'Roll Number' },
    { key: 'gender', label: 'Gender' },
    { key: 'dob', label: 'Date of Birth' },
    { key: 'email', label: 'Email Address' },
    { key: 'phone', label: 'Phone Number' },
    { key: 'address', label: 'Home Address' },
    { key: 'guardianName', label: 'Guardian Name' },
    { key: 'guardianPhone', label: 'Guardian Phone' },
    { key: 'bloodGroup', label: 'Blood Group' }
  ];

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

  const getStudentExportValue = (student, fieldKey) => {
    const cd = student?.customData && typeof student.customData === 'object' ? student.customData : {};
    const linkedParent = Array.isArray(student?.parents) ? student.parents[0]?.parent : null;

    switch (fieldKey) {
      case 'admissionNumber':
        return student?.admissionNumber || '';
      case 'firstName':
        return student?.firstName || cd.firstName || '';
      case 'lastName':
        return student?.lastName || cd.lastName || '';
      case 'rollNumber': {
        const roll = student?.rollNumber ?? cd.rollNumber ?? cd.rollNo;
        return roll !== undefined && roll !== null && String(roll).trim() !== '' ? String(roll).trim() : '';
      }
      case 'gender':
        return student?.gender || cd.gender || '';
      case 'dob': {
        const rawDob = student?.dob || cd.dob || cd.dateOfBirth || '';
        if (!rawDob) return '';
        const str = String(rawDob).trim();
        const isoMatch = str.match(/^(\d{4})-(\d{2})-(\d{2})/);
        if (isoMatch) return `${isoMatch[3]}/${isoMatch[2]}/${isoMatch[1]}`;
        return str;
      }
      case 'email':
        return (
          student?.email ||
          student?.studentEmail ||
          cd.studentEmail ||
          cd.studentMail ||
          cd.email ||
          student?.parentEmail ||
          cd.parentEmail ||
          cd.motherEmail ||
          linkedParent?.email ||
          ''
        );
      case 'phone':
        return (
          student?.phone ||
          student?.studentPhone ||
          cd.studentPhone ||
          cd.phone ||
          student?.parentPhone ||
          cd.parentPhone ||
          cd.emergencyContact ||
          cd.motherPhone ||
          linkedParent?.phone ||
          ''
        );
      case 'address': {
        const directAddress = student?.address || student?.homeAddress || cd.homeAddress || cd.address || cd.addressLine1 || '';
        if (directAddress) {
          const extras = [cd.addressLine2, cd.city, cd.district, cd.state, cd.pincode]
            .filter((part) => part && !String(directAddress).includes(String(part)));
          return extras.length > 0 ? `${directAddress}, ${extras.join(', ')}` : directAddress;
        }
        return [cd.addressLine1, cd.addressLine2, cd.city, cd.district, cd.state, cd.pincode].filter(Boolean).join(', ');
      }
      case 'guardianName':
        return (
          student?.guardianName ||
          cd.guardianName ||
          student?.parentName ||
          cd.parentName ||
          cd.fatherName ||
          cd.motherName ||
          linkedParent?.name ||
          ''
        );
      case 'guardianPhone':
        return (
          student?.guardianPhone ||
          cd.guardianPhone ||
          student?.parentPhone ||
          cd.parentPhone ||
          cd.emergencyContact ||
          cd.motherPhone ||
          linkedParent?.phone ||
          ''
        );
      case 'bloodGroup':
        return student?.bloodGroup || cd.bloodGroup || '';
      default:
        return student?.[fieldKey] ?? cd[fieldKey] ?? '';
    }
  };

  const handleExport = () => {
    if (students.length === 0) {
      toast.error("No student data available to export.");
      return;
    }

    const activeFields = Object.keys(selectedFields).filter(k => selectedFields[k]);
    if (activeFields.length === 0) {
      toast.error("Please select at least one column to export.");
      return;
    }

    const exportData = students.map((student, index) => {
      const row = { "S.No": index + 1 };
      availableFieldsList.forEach(field => {
        if (selectedFields[field.key]) {
          row[field.label] = getStudentExportValue(student, field.key);
        }
      });
      return row;
    });

    const worksheet = XLSX.utils.json_to_sheet(exportData);
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, worksheet, "Class Roster");

    const activeSectionName = sectionId
      ? (classDetails?.sections?.find((s) => s.id === sectionId)?.name || currentOption?.rawSection?.name || '')
      : getSectionName(classDetails);
    const defaultExportBase = classDetails
      ? `${classDetails.name}${activeSectionName ? `_Section_${activeSectionName}` : ''}_Students`
      : 'Class_Roster_Students';
    const rawName = exportFileName.trim() || defaultExportBase;
    const finalFileName = rawName.toLowerCase().endsWith('.xlsx') ? rawName : `${rawName}.xlsx`;

    XLSX.writeFile(workbook, finalFileName);
    setShowExportModal(false);
    toast.success("Student details exported successfully!");
  };

  const fetchClassAndStudents = useCallback(async (opts = {}) => {
    if (!schoolId || !classId) {
      setLoading(false);
      return;
    }
    if (!opts?.silent) {
      setLoading(true);
    }
    try {
      const studentParams = { classId, limit: 100 };
      if (sectionId) studentParams.sectionId = sectionId;
      const [classRes, studentsRes] = await Promise.all([
        getClass(classId),
        listStudents(studentParams)
      ]);
      const classData = classRes?.data || classRes;
      if (classData) {
        setClassDetails(classData);
      }
      const studentsList = Array.isArray(studentsRes?.data) ? studentsRes.data : (Array.isArray(studentsRes) ? studentsRes : []);
      const sorted = [...studentsList].sort((a, b) => (a.firstName || '').localeCompare(b.firstName || ''));
      setStudents(sorted);
    } catch (err) {
      console.error('Error fetching class and students in ClassRoster:', err);
    } finally {
      if (!opts?.silent) {
        setLoading(false);
      }
    }
  }, [schoolId, classId, sectionId]);

  useEffect(() => {
    fetchClassAndStudents();
  }, [fetchClassAndStudents]);

  const handleLiveRefresh = useCallback(() => {
    fetchClassAndStudents({ silent: true });
  }, [fetchClassAndStudents]);

  useLiveDataRefresh(handleLiveRefresh, [handleLiveRefresh], ['classes', 'students', 'attendance']);

  useEffect(() => {
    if (!schoolId) return;

    // Fetch Transport Routes via REST
    listRoutes().then(res => {
      const routes = Array.isArray(res?.data) ? res.data : (Array.isArray(res) ? res : []);
      setTransportRoutes(routes);
    }).catch(console.error);

    // Fetch Today's Forenoon Attendance via REST API
    let isAttendanceMounted = true;
    const loadTodayAttendance = async () => {
      try {
        const attParams = { classId, date: todayDate, limit: 10 };
        if (sectionId) attParams.sectionId = sectionId;
        const res = await listAttendanceSessions(attParams);
        if (!isAttendanceMounted) return;
        const sessions = Array.isArray(res?.data) ? res.data : (Array.isArray(res) ? res : []);
        const todaySession = sessions.find(s => s.session === 'FN') || sessions[0];
        if (todaySession) {
          let full = todaySession;
          if (!todaySession.records || todaySession.records.length === 0) {
            const detailRes = await getAttendanceSession(todaySession.id);
            if (!isAttendanceMounted) return;
            full = detailRes?.data || detailRes?.session || detailRes || todaySession;
          }
          const recs = {};
          (full.records || []).forEach(r => {
            if (r.studentId) recs[r.studentId] = r.status;
          });
          if (isAttendanceMounted) setAttendanceRecords(recs);
        } else {
          if (isAttendanceMounted) setAttendanceRecords({});
        }
      } catch (err) {
        console.error('Error fetching today attendance in ClassRoster:', err);
        if (isAttendanceMounted) setAttendanceRecords({});
      }
    };
    loadTodayAttendance();

    return () => {
      isAttendanceMounted = false;
    };
  }, [schoolId, classId, sectionId, todayDate]);

  const filteredStudents = students.filter(student => {
    const fullName = `${student.firstName || ''} ${student.lastName || ''} ${student.name || ''}`.trim().toLowerCase();
    return fullName.includes(searchQuery.toLowerCase()) ||
      (student.admissionNumber && student.admissionNumber.toLowerCase().includes(searchQuery.toLowerCase()));
  });

  // Calculate Stats
  const totalStudents = students.length;
  const boysCount = students.filter(s => isMale(s.gender)).length;
  const girlsCount = students.filter(s => isFemale(s.gender)).length;
  let presentCount = 0;
  let absentCount = 0;
  students.forEach(student => {
    if (attendanceRecords[student.id] === 'Present') presentCount++;
    if (attendanceRecords[student.id] === 'Absent') absentCount++;
  });

  const flattenedClassOptions = flattenClassesWithSections(classList);
  const currentSelectedKey = sectionId ? `${classId}:${sectionId}` : `${classId}:all`;
  const currentOption = flattenedClassOptions.find(o => o.key === currentSelectedKey)
    || flattenedClassOptions.find(o => o.classId === classId);

  useEffect(() => {
    if (!schoolId) return;
    let mounted = true;
    const localToday = getLocalTodayIso();
    getMySubstitutionClasses({ dateFrom: localToday, dateTo: localToday, limit: 10 })
      .then((res) => {
        if (!mounted) return;
        const rows = Array.isArray(res?.data) ? res.data : [];
        setTodaySubstitutions(rows);
      })
      .catch(() => {
        if (mounted) setTodaySubstitutions([]);
      });
    return () => {
      mounted = false;
    };
  }, [schoolId]);

  if (loading || !classListReady) {
    return (
      <div className="flex justify-center items-center h-[80vh]">
        <div className="h-8 w-8 animate-spin rounded-full border-4 border-primary-600 border-t-transparent"></div>
      </div>
    );
  }

  const todaySubstitutionsCard = todaySubstitutions.length > 0 ? (
    <div
      onClick={() => navigate('/teacher/substitutions')}
      className="bg-emerald-50/70 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800 rounded-2xl p-5 shadow-sm cursor-pointer hover:shadow-md transition-all flex flex-col sm:flex-row sm:items-center justify-between gap-4"
    >
      <div className="space-y-1">
        <div className="flex items-center gap-2">
          <span className="px-2 py-0.5 rounded-full text-[10px] font-black uppercase bg-emerald-600 text-white">
            Today&rsquo;s Substitution Classes ({todaySubstitutions.length})
          </span>
        </div>
        <p className="text-sm font-bold text-slate-900 dark:text-white">
          {todaySubstitutions
            .slice(0, 3)
            .map((s) => `P${s.periodNumber} · ${[s.className, s.sectionName].filter(Boolean).join('-')} (${s.subjectName || 'Class'} · ${formatTime12hr(s.startTime)})`)
            .join('  |  ')}
          {todaySubstitutions.length > 3 ? `  +${todaySubstitutions.length - 3} more` : ''}
        </p>
      </div>
      <span className="text-xs font-bold text-emerald-700 dark:text-emerald-300 whitespace-nowrap">
        View Schedule →
      </span>
    </div>
  ) : null;

  if (!classId) {
    return (
      <div className="p-8 max-w-4xl mx-auto mt-8 space-y-6">
        {todaySubstitutionsCard}
        <div className="p-8 text-center">
          <div className="w-16 h-16 bg-slate-100 dark:bg-slate-700 rounded-full flex items-center justify-center mx-auto mb-4">
            <Users size={32} className="text-slate-400 dark:text-slate-300" />
          </div>
          <p className="text-xl font-bold text-slate-900 dark:text-white mb-2">Not a Class Teacher</p>
          <p className="text-slate-500 dark:text-slate-400">You are not a class teacher of any class. The Class Dashboard is available only for class in-charge teachers. You can view your subject classes' students from the Attendance page.</p>
        </div>
      </div>
    );
  }

  return (
    <div className="p-8 max-w-7xl mx-auto pb-24 space-y-6">
      {todaySubstitutionsCard}
      {/*  {todaySchedule && (
        <AiDailyBriefing
          stats={{
            classTeacherOfCount: classList.length,
            todayName: todaySchedule.dayName,
            todayTeachingPeriodsCount: todaySchedule.teachingPeriods.length,
            todayTeachingPeriods: todaySchedule.teachingPeriods,
            todayClassTimetablePeriodsCount: todaySchedule.classPeriods.length,
            timetableUnavailable: Boolean(todaySchedule.unavailable)
          }}
        />
      )}
    */}
      <div className="mb-6 bg-gradient-to-r from-slate-900 to-slate-800 rounded-3xl p-8 text-white shadow-lg relative overflow-hidden">
        {/* Decorative elements */}
        <div className="absolute top-0 right-0 w-64 h-64 bg-white/5 rounded-full blur-3xl -translate-y-1/2 translate-x-1/3"></div>
        <div className="absolute bottom-0 right-1/4 w-48 h-48 bg-primary-500/20 rounded-full blur-2xl translate-y-1/2"></div>

        <div className="relative z-10 flex flex-col md:flex-row justify-between items-start md:items-end gap-4">
          <div>
            <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold bg-white/10 text-white border border-white/20 mb-4 backdrop-blur-sm">
              <Users size={14} /> Class Roster & Overview
            </span>
            <h1 className="text-4xl md:text-5xl font-black mb-2 tracking-tight">
              Class Dashboard
            </h1>
            <div className="flex flex-wrap items-center gap-3">
              <p className="text-slate-300 text-lg">
                {currentOption ? currentOption.label : (classDetails ? formatClassSection(classDetails) : 'Loading Class...')}
              </p>
              {(() => {
                // Class teachers of the SELECTED class/section (supports multi-teacher join table,
                // legacy single teacher, shared class-level assignment, and logged-in teacher fallback).
                const selectedSection = sectionId
                  ? (currentOption?.rawSection || classDetails?.sections?.find(sec => sec.id === sectionId))
                  : null;
                const detailSection = sectionId
                  ? classDetails?.sections?.find(sec => sec.id === sectionId)
                  : null;

                const teacherNames = [];
                const pushName = (name) => {
                  const trimmed = typeof name === 'string' ? name.trim() : '';
                  if (trimmed && !teacherNames.includes(trimmed)) teacherNames.push(trimmed);
                };

                // 1) All co-class-teachers from my-classes or class detail
                if (Array.isArray(selectedSection?.classTeachers)) {
                  selectedSection.classTeachers.forEach(t => pushName(t?.name));
                }
                if (Array.isArray(detailSection?.classTeachers)) {
                  detailSection.classTeachers.forEach(t => pushName(t?.name));
                }

                // 2) Single section-level teacher fallback
                if (teacherNames.length === 0) {
                  pushName(selectedSection?.classTeacher?.name || detailSection?.classTeacher?.name);
                }

                // 3) Class-level teacher of a class with single/no sections
                if (teacherNames.length === 0) {
                  const classLevelTeacher = (sectionId && classDetails?.sections?.length > 1) ? null : classDetails?.classTeacher;
                  pushName(classLevelTeacher?.name);
                }

                // 4) Logged-in teacher fallback if heading this unit
                if (teacherNames.length === 0) {
                  const iAmClassTeacherHere = Boolean(
                    currentOption?.rawSection?.isClassTeacher || (!sectionId && currentOption?.rawClass?.isClassTeacher)
                  );
                  const ownName = userProfile?.name || userProfile?.displayName || userProfile?.fullName || '';
                  if (iAmClassTeacherHere) pushName(ownName);
                }

                return teacherNames.length > 0 ? (
                  <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold bg-primary-500/30 text-white border border-primary-400/40 backdrop-blur-sm">
                    <GraduationCap size={14} /> Class Teacher: {teacherNames.join(', ')}
                  </span>
                ) : null;
              })()}
            </div>
          </div>

          {flattenedClassOptions.length > 1 && (
            <div className="w-full md:w-auto">
              <label className="text-xs font-bold text-slate-300 uppercase tracking-wider block mb-1">Select Class</label>
              <select
                value={currentOption?.key || ''}
                onChange={(e) => {
                  const opt = flattenedClassOptions.find(c => c.key === e.target.value || c.id === e.target.value);
                  if (opt) {
                    setClassId(opt.classId);
                    setSectionId(opt.sectionId || null);
                  }
                }}
                className="w-full md:w-auto px-4 py-2.5 bg-white/10 text-white rounded-xl border border-white/20 font-bold text-sm focus:outline-none focus:ring-2 focus:ring-primary-400 backdrop-blur-sm"
              >
                {flattenedClassOptions.map((c) => {
                  const isCt = Boolean(c.rawSection?.isClassTeacher || c.rawClass?.isClassTeacher);
                  return (
                    <option key={c.key} value={c.key} className="text-slate-900 bg-white">
                      {c.label}{isCt ? ' (Class Teacher)' : ''}
                    </option>
                  );
                })}
              </select>
            </div>
          )}
        </div>
      </div>

      {/* Stats Widgets */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mb-8">
        <div className="bg-white dark:bg-slate-900 rounded-2xl p-5 border border-slate-200 dark:border-slate-700 shadow-sm flex flex-col justify-between">
          <div className="flex justify-between items-start mb-2">
            <span className="text-slate-500 dark:text-slate-400 font-medium text-sm">Class Strength</span>
            <div className="p-2 bg-blue-50 text-blue-600 rounded-lg">
              <Users size={18} />
            </div>
          </div>
          <div className="text-3xl font-black text-slate-900 dark:text-white">{totalStudents}</div>
        </div>

        <div className="bg-white dark:bg-slate-900 rounded-2xl p-5 border border-slate-200 dark:border-slate-700 shadow-sm flex flex-col justify-between">
          <div className="flex justify-between items-start mb-2">
            <span className="text-slate-500 dark:text-slate-400 font-medium text-sm">Boys</span>
            <div className="p-2 bg-indigo-50 text-indigo-600 rounded-lg">
              <LuUser size={18} />
            </div>
          </div>
          <div className="text-3xl font-black text-slate-900 dark:text-white">{boysCount}</div>
        </div>

        <div className="bg-white dark:bg-slate-900 rounded-2xl p-5 border border-slate-200 dark:border-slate-700 shadow-sm flex flex-col justify-between">
          <div className="flex justify-between items-start mb-2">
            <span className="text-slate-500 dark:text-slate-400 font-medium text-sm">Girls</span>
            <div className="p-2 bg-pink-50 text-pink-600 rounded-lg">
              <LuUserRound size={18} />
            </div>
          </div>
          <div className="text-3xl font-black text-slate-900 dark:text-white">{girlsCount}</div>
        </div>

        <div
          onClick={() => navigate('/teacher/attendance')}
          className="bg-white dark:bg-slate-900 rounded-2xl p-5 border border-slate-200 dark:border-slate-700 shadow-sm flex flex-col justify-between cursor-pointer hover:shadow-md hover:border-primary-200 dark:hover:border-slate-700 transition-all hover:bg-slate-50/50"
        >
          <div className="flex justify-between items-start mb-2">
            <span className="text-slate-500 dark:text-slate-400 font-medium text-sm">Today's Attendance</span>
            <div className="flex gap-2">
              <div className="p-2 bg-green-50 text-green-600 rounded-lg" title="Present">
                <LuUserCheck size={18} />
              </div>
              <div className="p-2 bg-red-50 text-red-600 rounded-lg" title="Absent">
                <LuUserX size={18} />
              </div>
            </div>
          </div>
          <div className="flex items-end gap-2">
            <div className="text-3xl font-black text-green-600">{presentCount}</div>
            <div className="text-lg font-medium text-slate-400 dark:text-slate-300 mb-1">/</div>
            <div className="text-3xl font-black text-red-500">{absentCount}</div>
          </div>
        </div>
      </div>

      <div className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-700 shadow-sm overflow-hidden">
        {/* Toolbar */}
        <div className="p-4 border-b border-slate-200 dark:border-slate-700 flex flex-wrap gap-4 items-center justify-between bg-slate-50/50 dark:bg-slate-800/50">
          <div className="relative flex-1 max-w-md">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 dark:text-slate-300" size={18} />
            <input
              type="text"
              placeholder="Search students by name or admission number..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-full pl-10 pr-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 focus:outline-none focus:ring-2 focus:ring-primary-500 focus:border-transparent text-sm transition-all"
            />
          </div>

          <button
            onClick={() => {
              if (students.length === 0) {
                toast.error("No student data available to export.");
                return;
              }
              const defaultName = classDetails ? `${classDetails.name}_Section_${classDetails.section}_Students` : "Class_Roster_Students";
              setExportFileName(defaultName);
              setShowExportModal(true);
            }}
            className="inline-flex items-center gap-2 px-4 py-2.5 bg-primary-600 text-white rounded-xl text-sm font-bold hover:bg-primary-700 shadow-md shadow-primary-600/10 transition-all active:scale-[0.98]"
          >
            <LuFileDown size={18} />
            Export
          </button>
        </div>

        {/* Roster Table */}
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-slate-50 dark:bg-slate-800 border-b border-slate-200 dark:border-slate-700 text-slate-500 dark:text-slate-400 text-xs uppercase tracking-wider font-semibold">
                <th className="p-4 pl-6">Student Name</th>
                <th className="p-4">Admission No.</th>
                <th className="p-4">Gender</th>
                <th className="p-4">Bus Route</th>
                <th className="p-4">Bus Number</th>
                <th className="p-4 pr-6 text-right">Quick Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-sm">
              {filteredStudents.length === 0 ? (
                <tr>
                  <td colSpan="6" className="p-16 text-center text-slate-500 dark:text-slate-400">
                    <div className="w-16 h-16 bg-slate-100 dark:bg-slate-700 rounded-full flex items-center justify-center mx-auto mb-4">
                      <GraduationCap size={32} className="text-slate-400 dark:text-slate-300" />
                    </div>
                    <p className="text-lg font-bold text-slate-900 dark:text-white mb-1">No students found</p>
                    <p>There are no students matching your search, or none assigned to this class yet.</p>
                  </td>
                </tr>
              ) : (
                filteredStudents.map((student) => (
                  <tr key={student.id} className="hover:bg-slate-50/50 transition-colors">
                    <td className="p-4 pl-6">
                      <div className="flex items-center gap-3">
                        <div className="w-10 h-10 rounded-xl bg-primary-100 text-primary-700 flex items-center justify-center font-bold text-sm border border-primary-200 shadow-sm">
                          {(student.firstName?.charAt(0) || student.name?.charAt(0) || 'S').toUpperCase()}{(student.lastName?.charAt(0) || '').toUpperCase()}
                        </div>
                        <div>
                          <div className="font-bold text-slate-900 dark:text-white">
                            {student.firstName || student.lastName ? `${student.firstName || ''} ${student.lastName || ''}`.trim() : (student.name || 'Student')}
                          </div>
                          <div className="text-xs text-slate-500 dark:text-slate-400 flex items-center gap-1 mt-0.5">
                            <CheckCircle2 size={10} className="text-green-500" /> Active
                          </div>
                        </div>
                      </div>
                    </td>
                    <td className="p-4 font-mono font-medium text-slate-600 dark:text-slate-300 bg-slate-50/30">
                      {student.admissionNumber}
                    </td>
                    <td className="p-4 text-slate-600 dark:text-slate-300">
                      {normalizeGender(student.gender, '—')}
                    </td>
                    <td className="p-4 text-slate-600 dark:text-slate-300">
                      <div className="flex items-center gap-2">
                        <LuBus size={14} className="text-slate-400 dark:text-slate-300" />
                        {student.busRoute || student.transportDetails || <span className="text-slate-400 dark:text-slate-300 italic">—</span>}
                      </div>
                    </td>
                    <td className="p-4 text-slate-600 dark:text-slate-300">
                      {(() => {
                        const routeName = student.busRoute || student.transportDetails || student.transportRouteId;
                        if (!routeName) return <span className="text-slate-400 dark:text-slate-300 italic">—</span>;
                        const matchedRoute = transportRoutes.find(r => r.name === routeName || r.id === routeName);
                        const vehNo = matchedRoute?.vehicle?.registrationNumber || matchedRoute?.routeNumber || matchedRoute?.vehicleNumber;
                        return vehNo ? (
                          <span className="font-mono bg-slate-100 dark:bg-slate-700 px-2 py-1 rounded text-xs border border-slate-200 dark:border-slate-700">
                            {vehNo}
                          </span>
                        ) : <span className="text-slate-400 dark:text-slate-300 italic">Unknown</span>;
                      })()}
                    </td>
                    <td className="p-4 pr-6 text-right">
                      {/* These actions will be wired up in subsequent modules */}
                      <div className="flex justify-end gap-2">
                        <button
                          onClick={() => navigate('/teacher/grades')}
                          className="px-3 py-1.5 text-xs font-bold text-slate-600 dark:text-slate-300 hover:text-primary-700 hover:bg-primary-50 dark:hover:bg-slate-800 border border-slate-200 dark:border-slate-700 hover:border-primary-200 dark:hover:border-slate-700 rounded-lg transition-colors"
                        >
                          Add Grade
                        </button>
                        <button
                          onClick={() => navigate('/teacher/attendance')}
                          className="px-3 py-1.5 text-xs font-bold text-slate-600 dark:text-slate-300 hover:text-green-700 hover:bg-green-50 border border-slate-200 dark:border-slate-700 hover:border-green-200 rounded-lg transition-colors"
                        >
                          Attendance
                        </button>
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {showExportModal && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm z-[999] flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 rounded-3xl max-w-2xl w-full shadow-2xl border border-slate-100 dark:border-slate-800 overflow-hidden transform transition-all flex flex-col max-h-[85vh]">
            {/* Modal Header */}
            <div className="p-6 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between">
              <div>
                <h3 className="text-xl font-bold text-slate-900 dark:text-white">Export Student Roster</h3>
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
                    placeholder="e.g. Class_Roster_Students"
                    value={exportFileName}
                    onChange={(e) => setExportFileName(e.target.value)}
                    className="w-full px-4 py-2.5 border border-slate-200 dark:border-slate-700 rounded-xl focus:ring-2 focus:ring-primary-500 focus:border-primary-500 outline-none text-sm font-semibold"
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
    </div>
  );
}
