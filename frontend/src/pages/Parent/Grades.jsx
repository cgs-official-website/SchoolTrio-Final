import React, { useState, useEffect, useCallback, useRef } from 'react';
import { useLocation, useOutletContext } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { getStudentReportCards } from '../../api/reportCards';
import { getReportCardTemplate } from '../../api/reportCardTemplates';
import { adaptReportCards, normalizeReportCardTemplate } from '../../utils/reportCardAdapter';
import { useLiveDataRefresh } from '../../hooks/useLiveDataRefresh';
import { LuFileSpreadsheet as FileIcon, LuPrinter as Printer, LuArrowLeft as ArrowLeft, LuCalendar as Calendar, LuAward as Award, LuLoaderCircle as Loader2 } from 'react-icons/lu';
import toast from 'react-hot-toast';
import { downloadReportCardsPdf } from '../../utils/reportCardPdf';
import ReportCardView from '../../components/ReportCardView';

export default function ParentGrades() {
  const { userProfile } = useAuth();
  const outletContext = useOutletContext();
  const activeStudentIdFromContext = outletContext?.activeStudentId || outletContext?.activeChild?.id;
  const studentId = activeStudentIdFromContext || userProfile?.linkedStudentId;
  const location = useLocation();

  const [loading, setLoading] = useState(true);
  const [reportCards, setReportCards] = useState([]);
  const [selectedReport, setSelectedReport] = useState(null);
  const [activeTemplate, setActiveTemplate] = useState(null);
  const [selectedExamId, setSelectedExamId] = useState('');
  const [availableExams, setAvailableExams] = useState([]);

  const mountedRef = useRef(true);
  const cardRef = useRef(null);
  const currentStudentRef = useRef(studentId);
  const [downloadingPdf, setDownloadingPdf] = useState(false);

  const handleDownloadPdf = async () => {
    if (!cardRef.current) return;
    setDownloadingPdf(true);
    const t = toast.loading('Preparing PDF...');
    try {
      const safe = (s) => String(s || '').replace(/[^\w-]+/g, '_');
      await downloadReportCardsPdf(
        [cardRef.current],
        `${safe(selectedReport?.studentName)}_${safe(selectedReport?.examName)}_report_card.pdf`
      );
      toast.success('PDF downloaded', { id: t });
    } catch (err) {
      console.error(err);
      toast.error(err?.message || 'Failed to create PDF', { id: t });
    } finally {
      setDownloadingPdf(false);
    }
  };

  useEffect(() => {
    setSelectedReport(null);
    setSelectedExamId('');
  }, [location.pathname]);

  // Load the active published template configured by the school admin as fallback/context
  const fetchActiveTemplate = useCallback(async () => {
    try {
      const res = await getReportCardTemplate('report_card');
      const configData = res?.data?.config || res?.data;
      if (configData && mountedRef.current) {
        setActiveTemplate(configData);
      }
    } catch (error) {
      // Non-blocking template fallback
      console.warn("Could not fetch default report template:", error);
    }
  }, []);

  useEffect(() => {
    fetchActiveTemplate();
  }, [fetchActiveTemplate]);

  const fetchReportCards = useCallback(async (targetStudentId, silent = false, examFilter = '') => {
    if (!targetStudentId) {
      setReportCards([]);
      setLoading(false);
      return;
    }

    if (!silent) setLoading(true);

    try {
      const queryParams = { limit: 50, sortBy: 'publishedAt', sortOrder: 'desc' };
      if (examFilter) {
        queryParams.examId = examFilter;
      }

      const res = await getStudentReportCards(targetStudentId, queryParams);
      if (!mountedRef.current || currentStudentRef.current !== targetStudentId) return;

      const rawList = res?.data || [];
      const adaptedList = adaptReportCards(rawList);
      adaptedList.sort((a, b) => new Date(b.publishedAt || 0) - new Date(a.publishedAt || 0));
      setReportCards(adaptedList);

      // Populate distinct published exams from full list (when not filtered)
      if (!examFilter) {
        const examsMap = new Map();
        adaptedList.forEach(r => {
          if (r.examId && r.examName) {
            examsMap.set(r.examId, r.examName);
          }
        });
        setAvailableExams(Array.from(examsMap.entries()).map(([id, name]) => ({ id, name })));
      }
    } catch (error) {
      if (mountedRef.current && currentStudentRef.current === targetStudentId) {
        console.error("Error fetching report cards:", error);
        toast.error(error.message || "Failed to load report cards.");
        setReportCards([]);
      }
    } finally {
      if (mountedRef.current && currentStudentRef.current === targetStudentId) {
        if (!silent) setLoading(false);
      }
    }
  }, []);

  const handleExamChange = (newExamId) => {
    setSelectedExamId(newExamId);
    setSelectedReport(null);
    if (studentId) {
      fetchReportCards(studentId, false, newExamId);
    }
  };

  useEffect(() => {
    mountedRef.current = true;
    currentStudentRef.current = studentId;

    if (!studentId) {
      setReportCards([]);
      setLoading(false);
      return;
    }

    setSelectedReport(null);
    setSelectedExamId('');
    fetchReportCards(studentId, false, '');

    return () => {
      mountedRef.current = false;
    };
  }, [studentId, fetchReportCards]);

  // Live data synchronization for exams / report cards
  const handleLiveRefresh = useCallback(() => {
    if (studentId) {
      fetchReportCards(studentId, true);
    }
  }, [fetchReportCards, studentId]);

  useLiveDataRefresh(handleLiveRefresh, [handleLiveRefresh], ['exams', 'marks']);

  if (loading) {
    return (
      <div className="flex justify-center items-center h-[80vh]">
        <div className="h-8 w-8 animate-spin rounded-full border-4 border-primary-600 border-t-transparent"></div>
      </div>
    );
  }

  if (!studentId) {
    return (
      <div className="p-8 text-center text-slate-500 dark:text-slate-400">
        You must link a student to your account to view report cards.
      </div>
    );
  }

  if (selectedReport) {
    const rawTemplate = selectedReport.reportTemplate || activeTemplate;
    const template = normalizeReportCardTemplate(rawTemplate) || {
      themeColor: '#c99bc1',
      rawHtmlTemplate: null,
      originalDocxName: null,
      header: {
        schoolName: '',
        showLogo: true,
        showAddress: true,
        showPhone: true,
        showEmail: true,
        title: 'PROGRESS REPORT',
        subtitle: 'Academic Session 2024-2025'
      },
      studentFields: {
        admissionNo: true,
        dob: true,
        fatherName: true,
        motherName: true,
        attendance: true
      },
      grading: {
        style: 'marks_and_grades',
        columns: null,
        showTotal: true,
        showPercentage: true,
        showRank: false
      },
      footer: {
        signatures: ['Class Teacher', 'Principal', 'Parent'],
        gradingScaleText: 'A1: 91-100 | A2: 81-90 | B1: 71-80 | B2: 61-70 | C1: 51-60 | C2: 41-50 | D: 33-40 | E: Below 33',
        remarks: true
      }
    };
    
    const logoUrl = template.header?.logoUrl || userProfile?.schoolLogoUrl || '';
    

    return (
      <div className="p-4 sm:p-8 max-w-4xl mx-auto pb-24 min-w-0 w-full">
        {/* Actions bar */}
        <div className="flex justify-between items-center mb-6 print:hidden w-full">
          <button
            onClick={() => setSelectedReport(null)}
            className="flex items-center gap-2 px-4 py-2 text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white font-semibold bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors shadow-sm"
          >
            <ArrowLeft size={16} /> Back to List
          </button>
          <button
            onClick={handleDownloadPdf}
            disabled={downloadingPdf}
            className="flex items-center gap-2 px-5 py-2.5 bg-slate-900 text-white font-bold rounded-xl hover:bg-slate-800 transition-colors shadow-sm disabled:opacity-50"
          >
            {downloadingPdf ? <Loader2 size={16} className="animate-spin" /> : <Printer size={16} />}
            {downloadingPdf ? 'Preparing...' : 'Download Report Card'}
          </button>
        </div>

        <ReportCardView
          ref={cardRef}
          data-report-card
          template={template}
          profile={userProfile}
          logoUrl={logoUrl}
          examName={selectedReport.examName}
          student={{
            name: selectedReport.studentName,
            className: selectedReport.className,
            admissionNumber: selectedReport.admissionNumber,
            dateOfBirth: selectedReport.dateOfBirth,
            parentName: selectedReport.parentName
          }}
          marks={selectedReport.marks}
          totalObtained={selectedReport.totalObtained}
          totalMax={selectedReport.totalMax}
          percentage={selectedReport.percentage}
          overallGrade={selectedReport.overallGrade}
          attendanceSummary={selectedReport.attendanceSummary}
          remarks={selectedReport.remarks}
        />
      </div>
    );
  }

  return (
    <div className="p-4 sm:p-8 max-w-5xl mx-auto pb-24 min-w-0 w-full">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-8 w-full">
        <div className="flex items-center gap-3">
          <div className="w-12 h-12 bg-primary-50 text-primary-600 rounded-2xl flex items-center justify-center shadow-sm shrink-0">
            <Award size={24} />
          </div>
          <div className="min-w-0">
            <h1 className="text-3xl font-black text-slate-900 dark:text-white tracking-tight truncate">Academic Report Cards</h1>
            <p className="text-slate-500 dark:text-slate-400 text-sm mt-0.5 font-medium">View and download your child's published academic progress records</p>
          </div>
        </div>

        {availableExams.length > 0 && (
          <div className="flex items-center gap-2 self-start sm:self-auto bg-white dark:bg-slate-900 p-2 px-3.5 rounded-2xl border border-slate-200 dark:border-slate-700 shadow-sm">
            <label className="text-xs font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider whitespace-nowrap">Exam:</label>
            <select
              value={selectedExamId}
              onChange={(e) => handleExamChange(e.target.value)}
              className="bg-transparent text-sm font-bold text-slate-900 dark:text-white focus:outline-none cursor-pointer pr-2"
            >
              <option value="" className="text-slate-900 dark:text-white bg-white dark:bg-slate-900">All Published Exams</option>
              {availableExams.map(ex => (
                <option key={ex.id} value={ex.id} className="text-slate-900 dark:text-white bg-white dark:bg-slate-900">
                  {ex.name}
                </option>
              ))}
            </select>
          </div>
        )}
      </div>

      {reportCards.length === 0 ? (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-3xl p-12 text-center shadow-sm">
          <FileIcon className="mx-auto text-slate-300 mb-4" size={56} />
          <h3 className="text-slate-900 dark:text-white font-bold text-lg mb-1">No Report Cards Published</h3>
          <p className="text-slate-500 dark:text-slate-400 text-sm max-w-sm mx-auto">
            Official term-end report cards will appear here once finalized and published by the school administration.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          {reportCards.map((report) => (
            <div
              key={report.id}
              className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-3xl p-6 shadow-sm hover:shadow-md hover:border-slate-300 transition-all duration-200 flex flex-col justify-between"
            >
              <div>
                <div className="flex justify-between items-start gap-4">
                  <span className="px-3 py-1 rounded-full text-xs font-bold bg-primary-50 text-primary-700 border border-primary-100">
                    {report.className}
                  </span>
                  <span className="text-[11px] font-bold text-slate-400 dark:text-slate-300 flex items-center gap-1">
                    <Calendar size={12} />
                    {report.publishedAt ? new Date(report.publishedAt).toLocaleDateString('en-GB') : 'N/A'}
                  </span>
                </div>
                <h3 className="text-xl font-bold text-slate-900 dark:text-white mt-4">{report.examName}</h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 font-semibold">Published by: {report.publishedBy}</p>

                <div className="mt-6 flex items-baseline gap-1">
                  <span className="text-3xl font-black text-slate-900 dark:text-white">{report.percentage}%</span>
                  <span className="text-xs font-bold text-slate-400 dark:text-slate-300 uppercase">Overall Result</span>
                </div>
              </div>

              <div className="mt-6 pt-6 border-t border-slate-100 dark:border-slate-800 flex gap-3">
                <button
                  onClick={() => setSelectedReport(report)}
                  className="flex-1 py-2.5 bg-primary-600 hover:bg-primary-700 text-white font-bold rounded-xl transition-colors text-center text-sm shadow-sm"
                >
                  View Details
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
