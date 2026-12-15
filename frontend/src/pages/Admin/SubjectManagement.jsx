import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { useAuth } from '../../context/AuthContext';
import {
  listSubjects,
  createSubject,
  updateSubject,
  deleteSubject,
  bulkImportSubjects,
  getSubjectYearSetup,
  carryForwardSubjects,
  completeSubjectYearSetup
} from '../../api/subjects';
import { listStaff } from '../../api/staff';
import { useAcademicYear } from '../../context/AcademicYearContext';
import AcademicYearSetupPanel from '../../components/AcademicYearSetupPanel';
import {
  LuBookOpen,
  LuPlus,
  LuX,
  LuTrash2,
  LuPencil,
  LuUpload,
  LuDownload,
  LuFileDown,
  LuSearch,
  LuChevronDown,
  LuCheck,
  LuSparkles
} from 'react-icons/lu';
import * as XLSX from 'xlsx';
import toast from 'react-hot-toast';
import ConfirmModal from '../../components/ConfirmModal';
import usePermissions from '../../hooks/usePermissions';
import { useLiveDataRefresh } from '../../hooks/useLiveDataRefresh';
import { notifyDataChanged } from '../../utils/liveData';

const EXPORT_FIELD_OPTIONS = [
  { id: 'name', label: 'Subject Name', defaultChecked: true },
  { id: 'code', label: 'Subject Code', defaultChecked: true },
  { id: 'teachers', label: 'Assigned Teachers', defaultChecked: true },
  { id: 'id', label: 'Subject UUID', defaultChecked: false },
  { id: 'createdAt', label: 'Created Date', defaultChecked: false }
];

const getStaffDisplayName = (t) =>
  (t?.name || `${t?.firstName || ''} ${t?.lastName || ''}`.trim() || t?.email || 'Unnamed').trim();

export default function SubjectManagement() {
  const { userProfile } = useAuth();
  const { selected: selectedYear } = useAcademicYear();
  const { canCreate, canEdit, canDelete } = usePermissions();
  const hasCreatePermission = userProfile?.role?.toLowerCase() === 'admin' || userProfile?.role?.toLowerCase() === 'superadmin' || canCreate('subjects');
  const hasEditPermission = userProfile?.role?.toLowerCase() === 'admin' || userProfile?.role?.toLowerCase() === 'superadmin' || canEdit('subjects');
  const hasDeletePermission = userProfile?.role?.toLowerCase() === 'admin' || userProfile?.role?.toLowerCase() === 'superadmin' || canDelete('subjects');

  const [subjects, setSubjects] = useState([]);
  const [teachers, setTeachers] = useState([]);
  const [yearSetup, setYearSetup] = useState(null);
  const [setupAcademicYear, setSetupAcademicYear] = useState(null);
  const [showPendingOnly, setShowPendingOnly] = useState(false);
  const [busySetupAction, setBusySetupAction] = useState('');
  const [loading, setLoading] = useState(true);

  const isReadOnly = Boolean(yearSetup?.isReadOnly || selectedYear?.status === 'CLOSED');
  const effectiveCanCreate = hasCreatePermission && !isReadOnly;
  const effectiveCanEdit = hasEditPermission && !isReadOnly;
  const effectiveCanDelete = hasDeletePermission && !isReadOnly;

  // Form Modal State
  const [showModal, setShowModal] = useState(false);
  const [editingId, setEditingId] = useState(null);
  const [editingSubjectSuggestions, setEditingSubjectSuggestions] = useState({ ids: [], teachers: [] });
  const [confirmModal, setConfirmModal] = useState({ isOpen: false, onConfirm: null, message: '', title: '' });

  const [formData, setFormData] = useState({
    name: '',
    code: '',
    assignedTeacherIds: []
  });

  const [saving, setSaving] = useState(false);

  // Search & staff filter state
  const [subjectSearch, setSubjectSearch] = useState('');
  const [staffFilterId, setStaffFilterId] = useState('all');
  const [staffDropdownOpen, setStaffDropdownOpen] = useState(false);
  const [staffSearch, setStaffSearch] = useState('');
  const staffDropdownRef = useRef(null);

  // Bulk Import State
  const [showImportModal, setShowImportModal] = useState(false);
  const [importFile, setImportFile] = useState(null);
  const [importing, setImporting] = useState(false);

  // Field-Selection Export State
  const [showExportModal, setShowExportModal] = useState(false);
  const [selectedExportFields, setSelectedExportFields] = useState(['name', 'code', 'teachers']);

  const getSubjectAssignedTeacherIds = useCallback((subject) => {
    if (Array.isArray(subject?.assignedTeacherIds)) return subject.assignedTeacherIds;
    if (Array.isArray(subject?.assignedTeachers)) return subject.assignedTeachers.map(t => t.id).filter(Boolean);
    return [];
  }, []);

  const fetchData = useCallback(async (opts = {}) => {
    try {
      if (!opts?.silent) {
        setLoading(true);
      }
      const [subjectsRes, staffRes, setupRes] = await Promise.all([
        listSubjects({ limit: 500 }),
        listStaff({ staffType: 'teaching', limit: 100 }),
        getSubjectYearSetup().catch(() => null)
      ]);

      const setupPayload = setupRes?.data || null;
      setSubjects(Array.isArray(subjectsRes?.data) ? subjectsRes.data : []);
      setTeachers(Array.isArray(staffRes?.data) ? staffRes.data : []);
      setYearSetup(setupPayload?.setup || null);
      setSetupAcademicYear(setupPayload?.academicYear || selectedYear || null);
    } catch (error) {
      console.error("Error fetching subjects and teaching staff:", error);
      toast.error(error.response?.data?.message || "Failed to load subjects");
    } finally {
      if (!opts?.silent) {
        setLoading(false);
      }
    }
  }, [selectedYear]);

  useEffect(() => {
    setSubjects([]);
    setYearSetup(null);
    setShowModal(false);
    setEditingId(null);
    setSubjectSearch('');
    setStaffFilterId('all');
    setShowPendingOnly(false);
    fetchData();
  }, [selectedYear?.id, fetchData]);

  // Live data synchronization for subjects and staff assignments
  const handleLiveRefresh = useCallback(() => {
    fetchData({ silent: true });
  }, [fetchData]);
  useLiveDataRefresh(handleLiveRefresh, [handleLiveRefresh], ['subjects', 'staff', 'academic_years']);

  // Close staff filter dropdown on outside click
  useEffect(() => {
    const onClickOutside = (event) => {
      if (staffDropdownRef.current && !staffDropdownRef.current.contains(event.target)) {
        setStaffDropdownOpen(false);
      }
    };
    document.addEventListener('mousedown', onClickOutside);
    return () => document.removeEventListener('mousedown', onClickOutside);
  }, []);

  // If the selected staff disappears (deleted / list refreshed), reset the filter
  useEffect(() => {
    if (staffFilterId !== 'all' && !teachers.some(t => t.id === staffFilterId)) {
      setStaffFilterId('all');
    }
  }, [teachers, staffFilterId]);

  const selectedStaff = useMemo(
    () => (staffFilterId === 'all' ? null : teachers.find(t => t.id === staffFilterId) || null),
    [teachers, staffFilterId]
  );

  // Staff list for the filter dropdown (real teaching staff, searchable by name / email / employee id)
  const staffOptions = useMemo(() => {
    const q = staffSearch.trim().toLowerCase();
    return teachers
      .filter(t => {
        if (!q) return true;
        return getStaffDisplayName(t).toLowerCase().includes(q) ||
          (t.email || '').toLowerCase().includes(q) ||
          (t.employeeId || '').toLowerCase().includes(q);
      })
      .sort((a, b) => getStaffDisplayName(a).localeCompare(getStaffDisplayName(b)));
  }, [teachers, staffSearch]);

  // Subject cards after applying subject search + staff filter + pending filter
  const visibleSubjects = useMemo(() => {
    const q = subjectSearch.trim().toLowerCase();
    return subjects.filter(sub => {
      const matchesSearch = !q ||
        (sub.name || '').toLowerCase().includes(q) ||
        (sub.code || '').toLowerCase().includes(q);
      const assignedIds = getSubjectAssignedTeacherIds(sub);
      const matchesStaff = !selectedStaff || assignedIds.includes(selectedStaff.id);
      const matchesPending = !showPendingOnly || assignedIds.length === 0;
      return matchesSearch && matchesStaff && matchesPending;
    });
  }, [subjects, subjectSearch, selectedStaff, showPendingOnly, getSubjectAssignedTeacherIds]);

  const isFiltering = subjectSearch.trim() !== '' || staffFilterId !== 'all' || showPendingOnly;

  const handleCarryForward = async (opts = {}) => {
    setBusySetupAction('carry');
    try {
      await carryForwardSubjects(opts);
      toast.success(`Subjects carried forward to ${setupAcademicYear?.label || selectedYear?.label}`);
      notifyDataChanged('subjects');
      await fetchData({ silent: true });
    } catch (err) {
      toast.error(err?.message || 'Failed to carry forward subjects');
    } finally {
      setBusySetupAction('');
    }
  };

  const handleCompleteSetup = async () => {
    setBusySetupAction('complete');
    try {
      await completeSubjectYearSetup();
      toast.success(`Subject Management setup completed for ${setupAcademicYear?.label || selectedYear?.label}`);
      notifyDataChanged('subjects');
      await fetchData({ silent: true });
    } catch (err) {
      toast.error(err?.message || 'Failed to mark setup as completed');
    } finally {
      setBusySetupAction('');
    }
  };

  const handleUseSuggestedTeachers = async (subject) => {
    if (!effectiveCanEdit || !subject?.suggestedTeacherIds?.length) return;
    try {
      await updateSubject(subject.id, { assignedTeacherIds: subject.suggestedTeacherIds });
      toast.success(`Assigned suggested teacher(s) to ${subject.name}`);
      notifyDataChanged('subjects');
      fetchData({ silent: true });
    } catch (err) {
      toast.error(err?.message || 'Failed to assign suggested teachers');
    }
  };

  const handleOpenModal = (subject = null) => {
    if (isReadOnly) return;
    if (subject) {
      setEditingId(subject.id);
      const currentlyAssignedTeachers = getSubjectAssignedTeacherIds(subject);
      setEditingSubjectSuggestions({
        ids: Array.isArray(subject.suggestedTeacherIds) ? subject.suggestedTeacherIds : [],
        teachers: Array.isArray(subject.suggestedTeachers) ? subject.suggestedTeachers : []
      });
      setFormData({
        name: subject.name,
        code: subject.code || '',
        assignedTeacherIds: currentlyAssignedTeachers
      });
    } else {
      setEditingId(null);
      setEditingSubjectSuggestions({ ids: [], teachers: [] });
      setFormData({ name: '', code: '', assignedTeacherIds: [] });
    }
    setShowModal(true);
  };

  const handleSave = async (e) => {
    e.preventDefault();
    if (isReadOnly) {
      toast.error("Closed academic years are read-only.");
      return;
    }
    if (!formData.name?.trim()) return;

    const normalizedName = formData.name.trim();
    const normalizedCode = formData.code?.trim() || null;

    const isDuplicate = subjects.some(s =>
      s.id !== editingId && (
        s.name?.toLowerCase() === normalizedName.toLowerCase() ||
        (normalizedCode && s.code?.toLowerCase() === normalizedCode.toLowerCase())
      )
    );

    if (isDuplicate) {
      toast.error("A subject with this Name or Code already exists in this academic year.");
      return;
    }

    if (editingId && !effectiveCanEdit) {
      toast.error("You do not have permission to edit subjects.");
      return;
    }
    if (!editingId && !effectiveCanCreate) {
      toast.error("You do not have permission to create subjects.");
      return;
    }

    setSaving(true);
    try {
      const payload = {
        name: normalizedName,
        code: normalizedCode,
        assignedTeacherIds: Array.from(new Set(formData.assignedTeacherIds || []))
      };

      if (editingId) {
        await updateSubject(editingId, payload);
        toast.success("Subject updated successfully!");
      } else {
        await createSubject(payload);
        toast.success("Subject created successfully!");
      }

      if (selectedYear?.isCurrent) {
        notifyDataChanged('staff');
      }
      notifyDataChanged('subjects');
      setShowModal(false);
      fetchData({ silent: true });
    } catch (error) {
      console.error("Error saving subject:", error);
      if (error.response?.status === 409) {
        toast.error(error.response?.data?.message || "A subject with this name or code already exists.");
      } else if (error.response?.status === 403) {
        toast.error("You do not have permission to perform this action.");
      } else {
        toast.error(error.message || error.response?.data?.message || "Failed to save subject.");
      }
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = (id) => {
    if (!effectiveCanDelete) {
      toast.error(isReadOnly ? "Closed academic years are read-only." : "You do not have permission to delete subjects.");
      return;
    }
    setConfirmModal({
      isOpen: true,
      title: selectedYear?.isCurrent === false ? "Remove Subject from Academic Year" : "Delete Subject",
      message: selectedYear?.isCurrent === false
        ? `Remove this subject from academic year ${selectedYear.label}? Previous academic years and historical records will remain unchanged.`
        : "Are you sure you want to delete this subject? Make sure no active classes or academic records are assigned to it.",
      onConfirm: async () => {
        setConfirmModal(prev => ({ ...prev, isOpen: false }));
        try {
          await deleteSubject(id);
          setSubjects(prev => prev.filter(s => s.id !== id));
          notifyDataChanged('subjects');
          toast.success("Subject deleted successfully!");
          fetchData({ silent: true });
        } catch (error) {
          console.error("Error deleting subject:", error);
          if (error.response?.status === 409 || error.status === 409) {
            toast.error(error.message || error.response?.data?.message || "Cannot delete this subject because it is being used by existing academic records.");
          } else if (error.response?.status === 403 || error.status === 403) {
            toast.error("You do not have permission to delete subjects.");
          } else if (error.response?.status === 404 || error.status === 404) {
            toast.error("Subject not found.");
          } else {
            toast.error(error.message || error.response?.data?.message || "Failed to delete subject.");
          }
        }
      }
    });
  };

  const toggleTeacherAssignment = (teacherId) => {
    setFormData(prev => {
      const ids = prev.assignedTeacherIds || [];
      if (ids.includes(teacherId)) {
        return { ...prev, assignedTeacherIds: ids.filter(id => id !== teacherId) };
      } else {
        return { ...prev, assignedTeacherIds: [...ids, teacherId] };
      }
    });
  };

  // Bulk Import Handlers
  const handleDownloadTemplate = () => {
    const templateData = [
      {
        "Subject Name": "Mathematics",
        "Subject Code": "MATH101"
      },
      {
        "Subject Name": "Physics",
        "Subject Code": "PHY201"
      },
      {
        "Subject Name": "English Literature",
        "Subject Code": ""
      }
    ];
    const worksheet = XLSX.utils.json_to_sheet(templateData);
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, worksheet, "Subjects Template");
    XLSX.writeFile(workbook, "Subject_Import_Template.xlsx");
  };

  const getFlexibleColumnValue = (row, possibleHeaders) => {
    if (!row || typeof row !== 'object') return '';
    const keys = Object.keys(row);
    for (const header of possibleHeaders) {
      const target = header.toLowerCase();
      for (const key of keys) {
        if (key.trim().toLowerCase() === target) {
          const val = row[key];
          return val !== undefined && val !== null ? String(val).trim() : '';
        }
      }
    }
    return '';
  };

  const handleFileUpload = async () => {
    if (!importFile) {
      toast.error("Please select a file first.");
      return;
    }

    setImporting(true);
    const reader = new FileReader();

    reader.onload = async (e) => {
      try {
        const data = new Uint8Array(e.target.result);
        const workbook = XLSX.read(data, { type: 'array' });
        const sheetName = workbook.SheetNames[0];
        const worksheet = workbook.Sheets[sheetName];
        const jsonData = XLSX.utils.sheet_to_json(worksheet);

        if (jsonData.length === 0) {
          toast.error("The uploaded file is empty.");
          setImporting(false);
          return;
        }

        const rows = [];
        for (let i = 0; i < jsonData.length; i++) {
          const row = jsonData[i];
          const name = getFlexibleColumnValue(row, ['Subject Name', 'Subject', 'Name', 'Subject_Name', 'SubjectName', 'Title', 'Course']);
          const code = getFlexibleColumnValue(row, ['Subject Code', 'Code', 'Subject_Code', 'SubjectCode', 'Code_No', 'CodeNo']);

          if (name) {
            rows.push({
              name,
              code: code || undefined
            });
          }
        }

        if (rows.length === 0) {
          toast.error("No valid subject rows found in the uploaded file.");
          setImporting(false);
          return;
        }

        const response = await bulkImportSubjects({ rows });
        const result = response?.data || {};

        const addedCount = result.addedCount || 0;
        const skippedCount = result.skippedCount || 0;

        notifyDataChanged('subjects');
        await fetchData();

        toast.success(`Imported ${addedCount} subjects. (Skipped: ${skippedCount})`);
        setShowImportModal(false);
        setImportFile(null);
      } catch (err) {
        console.error("Error during subject bulk import:", err);
        toast.error(err?.message || "Failed to process import file.");
      } finally {
        setImporting(false);
      }
    };

    reader.onerror = () => {
      toast.error("Failed to read file");
      setImporting(false);
    };

    reader.readAsArrayBuffer(importFile);
  };

  // Field-Selection Export Handlers
  const toggleExportField = (fieldId) => {
    setSelectedExportFields(prev =>
      prev.includes(fieldId) ? prev.filter(f => f !== fieldId) : [...prev, fieldId]
    );
  };

  const handleSelectAllExportFields = () => {
    setSelectedExportFields(EXPORT_FIELD_OPTIONS.map(f => f.id));
  };

  const handleDeselectAllExportFields = () => {
    setSelectedExportFields([]);
  };

  const handleExecuteExport = () => {
    if (!subjects || subjects.length === 0) {
      toast.error("No subject data available to export.");
      return;
    }

    if (selectedExportFields.length === 0) {
      toast.error("Please select at least one field to export.");
      return;
    }

    const exportData = subjects.map(subject => {
      const row = {};
      const assignedStaff = Array.isArray(subject.assignedTeachers) && subject.assignedTeachers.length > 0
        ? subject.assignedTeachers
        : teachers.filter(t => getSubjectAssignedTeacherIds(subject).includes(t.id));
      const teacherNames = assignedStaff.map(t => getStaffDisplayName(t)).join(', ') || 'Pending / Not Assigned';

      if (selectedExportFields.includes('name')) {
        row['Subject Name'] = subject.name || '';
      }
      if (selectedExportFields.includes('code')) {
        row['Subject Code'] = subject.code || 'N/A';
      }
      if (selectedExportFields.includes('teachers')) {
        row['Assigned Teachers'] = teacherNames;
      }
      if (selectedExportFields.includes('id')) {
        row['Subject UUID'] = subject.id;
      }
      if (selectedExportFields.includes('createdAt')) {
        row['Created Date'] = subject.createdAt ? new Date(subject.createdAt).toLocaleDateString() : 'N/A';
      }

      return row;
    });

    const worksheet = XLSX.utils.json_to_sheet(exportData);
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, worksheet, "Subjects");
    XLSX.writeFile(workbook, `Subjects_Export_${new Date().toISOString().slice(0, 10)}.xlsx`);

    setShowExportModal(false);
    toast.success("Subject data exported successfully!");
  };

  if (loading) {
    return (
      <div className="flex justify-center items-center h-[80vh]">
        <div className="h-8 w-8 animate-spin rounded-full border-4 border-primary-600 border-t-transparent"></div>
      </div>
    );
  }

  return (
    <div className="p-4 sm:p-8 max-w-7xl mx-auto pb-24 h-[calc(100vh-2rem)] flex flex-col print:p-0 print:h-auto">
      <div className="flex flex-col md:flex-row justify-between items-start md:items-end mb-8 gap-4 shrink-0 w-full">
        <div className="min-w-0">
          <h1 className="text-3xl font-bold text-slate-900 dark:text-white truncate">Subject Management</h1>
          <p className="text-slate-500 dark:text-slate-400 mt-1">Create subjects and assign them to teaching staff.</p>
        </div>
        <div className="flex gap-3 flex-wrap w-full md:w-auto">
          {effectiveCanCreate && (
            <button
              onClick={() => setShowImportModal(true)}
              className="px-4 py-2 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700 rounded-xl font-medium hover:bg-slate-50 dark:hover:bg-slate-800 shadow-sm flex items-center gap-2 transition-colors"
            >
              <LuUpload size={18} /> Bulk Import
            </button>
          )}
          <button
            onClick={() => setShowExportModal(true)}
            className="px-4 py-2 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700 rounded-xl font-medium hover:bg-slate-50 dark:hover:bg-slate-800 shadow-sm flex items-center gap-2 transition-colors"
          >
            <LuDownload size={18} /> Export Data
          </button>
          {effectiveCanCreate && (
            <button
              onClick={() => handleOpenModal()}
              className="px-6 py-2 bg-primary-600 text-white rounded-xl font-bold hover:bg-primary-700 transition-colors flex items-center gap-2"
            >
              <LuPlus size={18} /> Add Subject
            </button>
          )}
        </div>
      </div>

      <div className="shrink-0">
        <AcademicYearSetupPanel
          moduleTitle="Subjects"
          carryForwardLabel="Carry Forward Subjects"
          unitLabel="subject"
          academicYear={setupAcademicYear || selectedYear}
          setup={yearSetup}
          hasWritePermission={hasCreatePermission || hasEditPermission}
          showPendingOnly={showPendingOnly}
          onTogglePendingOnly={() => setShowPendingOnly((prev) => !prev)}
          onCarryForward={handleCarryForward}
          onCompleteSetup={handleCompleteSetup}
          onCreateManual={() => handleOpenModal()}
          busyAction={busySetupAction}
        />
      </div>

      {/* Search + staff filter */}
      <div className="flex flex-col sm:flex-row gap-3 mb-6 shrink-0">
        <div className="relative flex-1 min-w-[220px] max-w-md">
          <LuSearch className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 dark:text-slate-300" size={18} />
          <input
            type="text"
            value={subjectSearch}
            onChange={(e) => setSubjectSearch(e.target.value)}
            placeholder="Search subjects by name or code..."
            aria-label="Search subjects"
            data-testid="subject-search"
            className="w-full pl-10 pr-9 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm focus:outline-none focus:ring-2 focus:ring-primary-500 focus:border-transparent"
          />
          {subjectSearch && (
            <button
              type="button"
              onClick={() => setSubjectSearch('')}
              className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-600 rounded"
              aria-label="Clear subject search"
            >
              <LuX size={16} />
            </button>
          )}
        </div>

        <div className="relative" ref={staffDropdownRef}>
          <button
            type="button"
            onClick={() => setStaffDropdownOpen(o => !o)}
            data-testid="subject-staff-filter"
            className={`w-full sm:w-64 px-3 py-2.5 rounded-xl border text-sm font-medium flex items-center justify-between gap-2 transition-colors ${selectedStaff
                ? 'bg-indigo-50 text-indigo-700 border-indigo-200'
                : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800'
              }`}
          >
            <span className="truncate">{selectedStaff ? getStaffDisplayName(selectedStaff) : 'Filter by Staff'}</span>
            <LuChevronDown size={16} className="shrink-0" />
          </button>

          {staffDropdownOpen && (
            <div className="absolute left-0 mt-2 w-full sm:w-72 bg-white dark:bg-slate-900 rounded-xl shadow-lg border border-slate-100 dark:border-slate-800 p-2 z-50">
              <div className="relative mb-2">
                <LuSearch className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" size={16} />
                <input
                  type="text"
                  autoFocus
                  value={staffSearch}
                  onChange={(e) => setStaffSearch(e.target.value)}
                  placeholder="Search staff..."
                  aria-label="Search staff"
                  data-testid="subject-staff-search"
                  className="w-full pl-9 pr-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm focus:outline-none focus:ring-2 focus:ring-primary-500"
                />
              </div>
              <div className="max-h-64 overflow-y-auto custom-scrollbar flex flex-col gap-1">
                {!staffSearch.trim() && (
                  <button
                    type="button"
                    onClick={() => { setStaffFilterId('all'); setStaffDropdownOpen(false); setStaffSearch(''); }}
                    className={`w-full px-3 py-2 text-left text-sm font-medium rounded-lg flex items-center justify-between ${staffFilterId === 'all' ? 'bg-indigo-50 text-indigo-700 font-semibold' : 'text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800'}`}
                  >
                    <span>All Staff</span>
                    {staffFilterId === 'all' && <LuCheck size={16} />}
                  </button>
                )}
                {staffOptions.length === 0 ? (
                  <p className="px-3 py-4 text-sm text-slate-400 text-center">No staff found</p>
                ) : (
                  staffOptions.map(t => {
                    const subjectCount = subjects.filter(s => getSubjectAssignedTeacherIds(s).includes(t.id)).length;
                    const active = staffFilterId === t.id;
                    return (
                      <button
                        type="button"
                        key={t.id}
                        onClick={() => { setStaffFilterId(t.id); setStaffDropdownOpen(false); setStaffSearch(''); }}
                        className={`w-full px-3 py-2 text-left text-sm font-medium rounded-lg flex items-center justify-between gap-2 ${active ? 'bg-indigo-50 text-indigo-700 font-semibold' : 'text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800'}`}
                      >
                        <span className="truncate">{getStaffDisplayName(t)}</span>
                        <span className="shrink-0 flex items-center gap-2">
                          <span className="text-[11px] text-slate-400">{subjectCount} subj</span>
                          {active && <LuCheck size={16} />}
                        </span>
                      </button>
                    );
                  })
                )}
              </div>
            </div>
          )}
        </div>

        {isFiltering && (
          <button
            type="button"
            onClick={() => { setSubjectSearch(''); setStaffFilterId('all'); setStaffSearch(''); setShowPendingOnly(false); }}
            className="px-3 py-2.5 text-sm font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-xl border border-slate-200 dark:border-slate-700 flex items-center gap-1.5"
          >
            <LuX size={16} /> Clear
          </button>
        )}
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6 flex-1 overflow-y-auto custom-scrollbar content-start">
        {subjects.length === 0 ? (
          (yearSetup?.status === 'SETUP_REQUIRED' && !isReadOnly) ? null : (
            <div className="col-span-full p-12 text-center bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-700">
              <LuBookOpen size={48} className="mx-auto text-slate-300 mb-4" />
              <h3 className="text-lg font-bold text-slate-900 dark:text-white">No Subjects Created</h3>
              <p className="text-slate-500 dark:text-slate-400 mt-1">
                {isReadOnly
                  ? `No subjects were configured for ${selectedYear?.label}.`
                  : 'Click the button above to add your first subject for this academic year.'}
              </p>
            </div>
          )
        ) : visibleSubjects.length === 0 ? (
          <div className="col-span-full p-12 text-center bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-700">
            <LuSearch size={48} className="mx-auto text-slate-300 mb-4" />
            <h3 className="text-lg font-bold text-slate-900 dark:text-white">No Matching Subjects</h3>
            <p className="text-slate-500 dark:text-slate-400 mt-1">
              {selectedStaff
                ? `${getStaffDisplayName(selectedStaff)} has no matching subjects assigned.`
                : 'No subjects match your current search or filter.'}
            </p>
          </div>
        ) : (
          visibleSubjects.map(subject => {
            const assignedIds = getSubjectAssignedTeacherIds(subject);
            const assignedStaff = Array.isArray(subject.assignedTeachers) && subject.assignedTeachers.length > 0
              ? subject.assignedTeachers
              : teachers.filter(t => assignedIds.includes(t.id));

            return (
              <div key={subject.id} className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-700 p-6 shadow-sm hover:shadow-md transition-shadow relative group">
                <div className="flex justify-between items-start mb-4">
                  <div className="w-12 h-12 bg-primary-50 rounded-xl flex items-center justify-center text-primary-600">
                    <LuBookOpen size={24} />
                  </div>
                  <div className="flex gap-2">
                    {effectiveCanEdit && (
                      <button onClick={() => handleOpenModal(subject)} className="p-2 text-slate-400 dark:text-slate-300 hover:text-primary-600 hover:bg-primary-50 dark:hover:bg-slate-800 rounded-lg transition-colors" title="Edit Subject">
                        <LuPencil size={18} />
                      </button>
                    )}
                    {effectiveCanDelete && (
                      <button onClick={() => handleDelete(subject.id)} className="p-2 text-slate-400 dark:text-slate-300 hover:text-red-600 hover:bg-red-50 dark:hover:bg-slate-800 rounded-lg transition-colors" title={selectedYear?.isCurrent === false ? `Remove from ${selectedYear.label}` : 'Delete Subject'}>
                        <LuTrash2 size={18} />
                      </button>
                    )}
                  </div>
                </div>
                <h3 className="text-xl font-bold text-slate-900 dark:text-white">{subject.name}</h3>
                {subject.code && <p className="text-sm font-semibold text-slate-500 dark:text-slate-400 mb-4">{subject.code}</p>}

                <div className="mt-4 pt-4 border-t border-slate-100 dark:border-slate-800">
                  <p className="text-xs font-bold text-slate-400 dark:text-slate-300 uppercase mb-2">Assigned Teachers</p>
                  <div className="flex flex-wrap gap-2">
                    {assignedStaff.length > 0 ? (
                      assignedStaff.map(teacher => {
                        const name = getStaffDisplayName(teacher);
                        return (
                          <span key={teacher.id} className="px-2.5 py-1 bg-slate-100 dark:bg-slate-700 text-slate-600 dark:text-slate-300 text-xs font-semibold rounded-lg border border-slate-200 dark:border-slate-700">
                            {name}
                          </span>
                        );
                      })
                    ) : (
                      <span className="px-2.5 py-1 bg-amber-50 text-amber-700 dark:bg-amber-900/30 dark:text-amber-300 text-xs font-bold rounded-lg border border-amber-200 dark:border-amber-800">
                        Pending / Not Assigned
                      </span>
                    )}
                  </div>
                  {assignedStaff.length === 0 && subject.suggestedTeachers?.length > 0 && effectiveCanEdit && (
                    <div className="mt-2.5 px-3 py-2 rounded-xl bg-amber-50/70 dark:bg-amber-900/20 border border-amber-200/80 dark:border-amber-800 flex items-center justify-between gap-2 text-xs">
                      <span className="text-amber-800 dark:text-amber-300 flex items-center gap-1.5 truncate">
                        <LuSparkles size={13} className="shrink-0" />
                        Suggested: {subject.suggestedTeachers.map(t => getStaffDisplayName(t)).join(', ')}
                      </span>
                      <button
                        type="button"
                        onClick={() => handleUseSuggestedTeachers(subject)}
                        className="font-bold text-primary-600 hover:text-primary-700 shrink-0"
                      >
                        Use Suggested
                      </button>
                    </div>
                  )}
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* Add / Edit Subject Modal */}
      {showModal && (
        <div className="fixed inset-0 bg-slate-900/50 backdrop-blur-sm flex items-center justify-center z-50 p-4">
          <div className="bg-white dark:bg-slate-900 rounded-3xl w-full max-w-lg shadow-2xl flex flex-col max-h-[90vh]">
            <div className="p-6 border-b border-slate-100 dark:border-slate-800 flex justify-between items-center shrink-0">
              <h2 className="text-xl font-bold text-slate-900 dark:text-white">
                {editingId ? 'Edit Subject' : 'Add Subject'}
              </h2>
              <button onClick={() => setShowModal(false)} className="p-2 text-slate-400 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700 rounded-full">
                <LuX size={20} />
              </button>
            </div>

            <form onSubmit={handleSave} className="flex-1 overflow-y-auto custom-scrollbar p-6 space-y-6">
              <div>
                <label className="block text-sm font-semibold text-slate-700 dark:text-slate-200 mb-1">Subject Name *</label>
                <input
                  type="text" required
                  value={formData.name}
                  onChange={e => setFormData({ ...formData, name: e.target.value })}
                  className="w-full px-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 focus:ring-2 focus:ring-primary-500 bg-white dark:bg-slate-900 text-slate-900 dark:text-white"
                  placeholder="e.g. Mathematics"
                />
              </div>
              <div>
                <label className="block text-sm font-semibold text-slate-700 dark:text-slate-200 mb-1">Subject Code (Optional)</label>
                <input
                  type="text"
                  value={formData.code}
                  onChange={e => setFormData({ ...formData, code: e.target.value })}
                  className="w-full px-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 focus:ring-2 focus:ring-primary-500 bg-white dark:bg-slate-900 text-slate-900 dark:text-white"
                  placeholder="e.g. MATH101"
                />
              </div>

              <div>
                <label className="block text-sm font-semibold text-slate-700 dark:text-slate-200 mb-2">Assign to Teaching Staff</label>
                {editingId && (formData.assignedTeacherIds || []).length === 0 && editingSubjectSuggestions.teachers?.length > 0 && (
                  <div className="mb-2 flex items-center justify-between gap-2 px-3 py-1.5 rounded-xl bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 text-xs">
                    <span className="text-amber-800 dark:text-amber-300 truncate">
                      Suggested from previous year: {editingSubjectSuggestions.teachers.map(t => getStaffDisplayName(t)).join(', ')}
                    </span>
                    <button
                      type="button"
                      onClick={() => setFormData(prev => ({ ...prev, assignedTeacherIds: editingSubjectSuggestions.ids }))}
                      className="font-bold text-primary-600 hover:text-primary-700 shrink-0"
                    >
                      Apply
                    </button>
                  </div>
                )}
                <div className="space-y-2 border border-slate-200 dark:border-slate-700 rounded-xl p-4 max-h-60 overflow-y-auto custom-scrollbar bg-slate-50/50 dark:bg-slate-800/50">
                  {teachers.length === 0 ? (
                    <p className="text-sm text-slate-500 dark:text-slate-400 italic">No teaching staff found.</p>
                  ) : (
                    teachers.map(teacher => {
                      const name = teacher.name || `${teacher.firstName || ''} ${teacher.lastName || ''}`.trim();
                      const isAssigned = (formData.assignedTeacherIds || []).includes(teacher.id);
                      return (
                        <label key={teacher.id} className="flex items-center gap-3 p-2 hover:bg-white dark:hover:bg-slate-800 rounded-lg cursor-pointer transition-colors border border-transparent hover:border-slate-200">
                          <input
                            type="checkbox"
                            checked={isAssigned}
                            onChange={() => toggleTeacherAssignment(teacher.id)}
                            className="w-4 h-4 text-primary-600 rounded border-slate-300 dark:border-slate-600 focus:ring-primary-500"
                          />
                          <span className="text-sm font-medium text-slate-700 dark:text-slate-200">{name}</span>
                        </label>
                      );
                    })
                  )}
                </div>
              </div>
            </form>

            <div className="p-6 border-t border-slate-100 dark:border-slate-800 flex justify-end gap-3 shrink-0 bg-slate-50 dark:bg-slate-800">
              <button
                type="button" onClick={() => setShowModal(false)}
                className="px-5 py-2.5 text-slate-600 dark:text-slate-300 font-medium hover:bg-slate-200 dark:hover:bg-slate-600 rounded-xl transition-colors"
              >
                Cancel
              </button>
              <button
                onClick={handleSave}
                disabled={saving}
                className="w-full sm:w-auto px-4 py-2 bg-primary-600 text-white text-sm font-semibold hover:bg-primary-700 rounded-xl transition-colors disabled:opacity-50"
              >
                {saving ? 'Saving...' : 'Save Subject'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Bulk Import Modal */}
      {showImportModal && (
        <div className="fixed inset-0 bg-slate-900/50 backdrop-blur-sm flex items-center justify-center z-50 p-4">
          <div className="bg-white dark:bg-slate-900 rounded-3xl w-full max-w-lg shadow-2xl overflow-hidden border border-slate-100 dark:border-slate-800">
            <div className="p-6 border-b border-slate-100 dark:border-slate-800 flex justify-between items-center">
              <h2 className="text-xl font-bold text-slate-900 dark:text-white flex items-center gap-2">
                <LuUpload size={22} className="text-primary-600" /> Bulk Import Subjects
              </h2>
              <button
                onClick={() => setShowImportModal(false)}
                className="p-2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 rounded-full transition-colors"
              >
                <LuX size={20} />
              </button>
            </div>

            <div className="p-6 space-y-6">
              <div className="bg-slate-50 dark:bg-slate-800/50 p-4 rounded-2xl border border-slate-100 dark:border-slate-800">
                <h4 className="font-semibold text-slate-900 dark:text-white mb-2">Instructions</h4>
                <ul className="text-sm text-slate-600 dark:text-slate-400 list-disc list-inside space-y-1">
                  <li>Download the sample template file below.</li>
                  <li>Fill in <b>Subject Name</b> (Mandatory).</li>
                  <li>Fill in <b>Subject Code</b> (Optional).</li>
                  <li>Upload the completed spreadsheet (.xlsx, .xls, .csv).</li>
                </ul>
                <button
                  onClick={handleDownloadTemplate}
                  className="mt-3 text-primary-600 hover:text-primary-700 text-sm font-semibold flex items-center gap-1 transition-colors"
                >
                  <LuFileDown size={16} /> Download Template
                </button>
              </div>

              <div>
                <label className="block text-sm font-semibold text-slate-700 dark:text-slate-200 mb-2">Select Excel File</label>
                <input
                  type="file"
                  accept=".xlsx, .xls, .csv"
                  onChange={(e) => setImportFile(e.target.files[0])}
                  className="w-full text-sm text-slate-500 file:mr-4 file:py-2.5 file:px-4 file:rounded-xl file:border-0 file:text-sm file:font-semibold file:bg-primary-50 file:text-primary-700 hover:file:bg-primary-100 transition-all border border-slate-200 dark:border-slate-700 rounded-xl"
                />
              </div>
            </div>

            <div className="p-4 border-t border-slate-100 dark:border-slate-800 bg-slate-50 dark:bg-slate-800 flex justify-end gap-3">
              <button
                onClick={() => setShowImportModal(false)}
                className="px-4 py-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 rounded-xl font-bold hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors"
              >
                Cancel
              </button>
              <button
                onClick={handleFileUpload}
                disabled={importing || !importFile}
                className="px-6 py-2 bg-primary-600 text-white rounded-xl font-bold hover:bg-primary-700 disabled:opacity-50 transition-colors flex items-center gap-2"
              >
                {importing ? 'Importing...' : <><LuUpload size={18} /> Start Import</>}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Export Field-Selection Modal */}
      {showExportModal && (
        <div className="fixed inset-0 bg-slate-900/50 backdrop-blur-sm flex items-center justify-center z-50 p-4">
          <div className="bg-white dark:bg-slate-900 rounded-3xl w-full max-w-md shadow-2xl overflow-hidden border border-slate-100 dark:border-slate-800">
            <div className="p-6 border-b border-slate-100 dark:border-slate-800 flex justify-between items-center">
              <h2 className="text-xl font-bold text-slate-900 dark:text-white flex items-center gap-2">
                <LuDownload size={22} className="text-primary-600" /> Export Subjects
              </h2>
              <button
                onClick={() => setShowExportModal(false)}
                className="p-2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 rounded-full transition-colors"
              >
                <LuX size={20} />
              </button>
            </div>

            <div className="p-6 space-y-4">
              <div className="flex justify-between items-center pb-2 border-b border-slate-100 dark:border-slate-800">
                <span className="text-sm font-semibold text-slate-700 dark:text-slate-300">Select Fields to Export</span>
                <div className="flex gap-3 text-xs font-semibold">
                  <button onClick={handleSelectAllExportFields} className="text-primary-600 hover:underline">Select All</button>
                  <span className="text-slate-300">|</span>
                  <button onClick={handleDeselectAllExportFields} className="text-slate-500 hover:underline">Deselect All</button>
                </div>
              </div>

              <div className="space-y-2 max-h-60 overflow-y-auto custom-scrollbar">
                {EXPORT_FIELD_OPTIONS.map(field => {
                  const isChecked = selectedExportFields.includes(field.id);
                  return (
                    <label
                      key={field.id}
                      className="flex items-center gap-3 p-3 rounded-xl border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer transition-colors"
                    >
                      <input
                        type="checkbox"
                        checked={isChecked}
                        onChange={() => toggleExportField(field.id)}
                        className="w-4 h-4 text-primary-600 rounded border-slate-300 focus:ring-primary-500"
                      />
                      <span className="text-sm font-medium text-slate-800 dark:text-slate-200">{field.label}</span>
                    </label>
                  );
                })}
              </div>
            </div>

            <div className="p-4 border-t border-slate-100 dark:border-slate-800 bg-slate-50 dark:bg-slate-800 flex justify-end gap-3">
              <button
                onClick={() => setShowExportModal(false)}
                className="px-4 py-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 rounded-xl font-bold hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors"
              >
                Cancel
              </button>
              <button
                onClick={handleExecuteExport}
                className="px-6 py-2 bg-primary-600 text-white rounded-xl font-bold hover:bg-primary-700 transition-colors flex items-center gap-2"
              >
                <LuDownload size={18} /> Export Excel
              </button>
            </div>
          </div>
        </div>
      )}

      <ConfirmModal
        isOpen={confirmModal.isOpen}
        onClose={() => setConfirmModal(prev => ({ ...prev, isOpen: false }))}
        onConfirm={confirmModal.onConfirm}
        message={confirmModal.message}
        title={confirmModal.title}
      />
    </div>
  );
}
