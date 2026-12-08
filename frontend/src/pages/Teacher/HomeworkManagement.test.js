import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';

describe('BUG-001: Teacher Portal Homework Status Read-Only Verification', () => {
  const filePath = path.resolve(__dirname, 'HomeworkManagement.jsx');
  const fileContent = fs.readFileSync(filePath, 'utf-8');

  it('verifies Teacher Portal does NOT contain an editable status select dropdown in the roster', () => {
    // Should not contain select with status options in student roster
    expect(fileContent).not.toMatch(/<select[^>]*value=\{status\}[^>]*onChange/);
    expect(fileContent).not.toContain('<option value="Not Started">Not Started</option>');
    expect(fileContent).not.toContain('<option value="In Progress">In Progress</option>');
    expect(fileContent).not.toContain('<option value="Completed">Completed</option>');
    expect(fileContent).not.toContain('<option value="Submitted">Submitted</option>');
  });

  it('verifies Teacher Portal renders status using a read-only badge', () => {
    // Should contain read-only rounded-full badge rendering
    expect(fileContent).toContain('rounded-full text-xs font-bold whitespace-nowrap');
    expect(fileContent).toContain('{status}');
  });

  it('verifies status mutation handler handleUpdateStudentSubmission is removed', () => {
    expect(fileContent).not.toContain('handleUpdateStudentSubmission');
    expect(fileContent).not.toContain('updateSubmission(');
  });

  it('verifies Excel evaluation upload omits teacher-driven status mutation', () => {
    // Should not push status in Excel submissions
    expect(fileContent).not.toMatch(/submissionsByHwId\.get\(targetHwId\)\.push\(\{[^}]*status:/);
    // Excel template should designate status as Read Only
    expect(fileContent).toContain('Status (Read Only)');
    expect(fileContent).toContain('Status is read-only');
  });

  it('verifies status labels and color mappings are preserved for viewing', () => {
    expect(fileContent).toContain("if (status === 'In Progress') statusColor = 'bg-amber-100 text-amber-700 dark:bg-amber-950 dark:text-amber-300';");
    expect(fileContent).toContain("if (status === 'Completed') statusColor = 'bg-blue-100 text-blue-700 dark:bg-blue-950 dark:text-blue-300';");
    expect(fileContent).toContain("if (status === 'Submitted') statusColor = 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300';");
  });

  it('verifies delete option is accessible on cards, tracking modal, and edit modal with elevated delete confirmation z-index', () => {
    expect(fileContent).toContain('const hasDeletePermission = isAdminActor || canDelete(\'homework\') || hasEditPermission || hasCreatePermission;');
    expect(fileContent).toContain('confirmDelete(hw.id)');
    expect(fileContent).toContain('confirmDelete(selectedHomework.id)');
    expect(fileContent).toContain('confirmDelete(editingHomework.id)');
    expect(fileContent).toContain('z-[100]');
  });

  it('verifies AdminHomework page also exposes delete option on cards and tracking modal', () => {
    const adminPath = path.resolve(__dirname, '../Admin/AdminHomework.jsx');
    const adminContent = fs.readFileSync(adminPath, 'utf-8');
    expect(adminContent).toContain("import { listHomework, getHomework, deleteHomework } from '../../api/homework';");
    expect(adminContent).toContain('confirmDelete(hw.id)');
    expect(adminContent).toContain('confirmDelete(selectedHomework.id)');
    expect(adminContent).toContain('await deleteHomework(deletingId);');
    expect(adminContent).toContain('title="Delete Homework"');
  });

  it('verifies roll number is included in both Roster export and Evaluation Template download', () => {
    expect(fileContent).toContain("if (selectedFields.rollNumber) row['Roll Number'] = formatRollNumber(student.rollNumber);");
    expect(fileContent).toContain("const headers = ['Homework Title', 'Student Name', 'Admission Number', 'Roll Number', 'Status (Read Only)', 'Grade', 'Feedback'];");
    expect(fileContent).toContain('formatRollNumber(s.rollNumber)');
  });

  it('verifies homework assigning and edit forms upload files immediately with fallback and expanded document support', () => {
    expect(fileContent).toContain('handleAttachmentFileSelect');
    expect(fileContent).toContain("HOMEWORK_ACCEPT = '.jpg,.jpeg,.png,.webp,.pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt'");
    expect(fileContent).toContain("handleAttachmentFileSelect(e, 'create')");
    expect(fileContent).toContain("handleAttachmentFileSelect(e, 'edit')");
    expect(fileContent).toContain("useLiveDataRefresh(() => fetchHomeworkList(true), [fetchHomeworkList], 'homework');");
  });
});
