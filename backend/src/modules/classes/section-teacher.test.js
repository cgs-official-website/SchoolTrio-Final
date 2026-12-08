import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  addSectionClassTeacher,
  removeSectionClassTeacher,
  setSectionClassTeachers,
  setStaffClassTeacherSections,
  setSectionClassTeacher
} from './section-teacher.js';

function createMockTx(initialLinks = [], initialSections = [], initialClasses = [], initialStaff = []) {
  const links = initialLinks.map(l => ({ ...l }));
  const sections = initialSections.map(s => ({ ...s }));
  const classes = initialClasses.map(c => ({ ...c }));
  const staffProfiles = initialStaff.map(p => ({
    ...p,
    customData: p.customData ? JSON.parse(JSON.stringify(p.customData)) : {}
  }));

  return {
    _state: { links, sections, classes, staffProfiles },
    sectionClassTeacher: {
      findMany: vi.fn(async ({ where } = {}) => {
        let res = links.filter(l => {
          if (where?.schoolId && l.schoolId !== where.schoolId) return false;
          if (where?.sectionId && l.sectionId !== where.sectionId) return false;
          if (where?.staffId && l.staffId !== where.staffId) return false;
          return true;
        });
        res.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
        return res.map(l => {
          const sec = sections.find(s => s.id === l.sectionId);
          return {
            ...l,
            section: sec ? { classId: sec.classId } : undefined
          };
        });
      }),
      upsert: vi.fn(async ({ where, create }) => {
        const key = where?.sectionId_staffId;
        const found = links.find(l => l.sectionId === key.sectionId && l.staffId === key.staffId);
        if (!found) {
          links.push({ ...create, createdAt: links.length + 1 });
          return create;
        }
        return found;
      }),
      createMany: vi.fn(async ({ data, skipDuplicates }) => {
        let count = 0;
        for (const item of data || []) {
          const exists = links.some(l => l.sectionId === item.sectionId && l.staffId === item.staffId);
          if (exists && skipDuplicates) continue;
          links.push({ ...item, createdAt: links.length + 1 });
          count++;
        }
        return { count };
      }),
      deleteMany: vi.fn(async ({ where }) => {
        let removed = 0;
        for (let i = links.length - 1; i >= 0; i--) {
          const l = links[i];
          const matchSchool = !where?.schoolId || l.schoolId === where.schoolId;
          const matchSection = !where?.sectionId || l.sectionId === where.sectionId;
          const matchStaff = !where?.staffId || l.staffId === where.staffId;
          const matchStaffIn = !where?.staffId?.in || where.staffId.in.includes(l.staffId);
          const matchSectionIn = !where?.sectionId?.in || where.sectionId.in.includes(l.sectionId);
          const matchStaffSingle = typeof where?.staffId === 'string' ? l.staffId === where.staffId : true;
          const matchSectionSingle = typeof where?.sectionId === 'string' ? l.sectionId === where.sectionId : true;
          if (matchSchool && matchSectionSingle && matchStaffSingle && matchStaffIn && matchSectionIn && matchSection && matchStaff) {
            links.splice(i, 1);
            removed++;
          }
        }
        return { count: removed };
      })
    },
    section: {
      findUnique: vi.fn(async ({ where }) => sections.find(s => s.id === where.id) || null),
      findFirst: vi.fn(async ({ where }) => sections.find(s => (!where?.id || s.id === where.id) && (!where?.schoolId || s.schoolId === where.schoolId)) || null),
      findMany: vi.fn(async ({ where }) => sections.filter(s => {
        if (where?.schoolId && s.schoolId !== where.schoolId) return false;
        if (where?.classId && s.classId !== where.classId) return false;
        return true;
      })),
      update: vi.fn(async ({ where, data }) => {
        const s = sections.find(item => item.id === where.id);
        if (s) Object.assign(s, data);
        return s;
      }),
      updateMany: vi.fn(async ({ where, data }) => {
        let count = 0;
        for (const s of sections) {
          if ((!where?.id || s.id === where.id) && (!where?.schoolId || s.schoolId === where.schoolId)) {
            Object.assign(s, data);
            count++;
          }
        }
        return { count };
      })
    },
    class: {
      findUnique: vi.fn(async ({ where }) => classes.find(c => c.id === where.id) || null),
      findFirst: vi.fn(async ({ where }) => classes.find(c => {
        if (where?.id && c.id !== where.id) return false;
        if (where?.schoolId && c.schoolId !== where.schoolId) return false;
        if (where?.classTeacherId && c.classTeacherId !== where.classTeacherId) return false;
        if (where?.sections?.none && sections.some(s => s.classId === c.id)) return false;
        return true;
      }) || null),
      update: vi.fn(async ({ where, data }) => {
        const c = classes.find(item => item.id === where.id);
        if (c) Object.assign(c, data);
        return c;
      }),
      updateMany: vi.fn(async ({ where, data }) => {
        let count = 0;
        for (const c of classes) {
          if ((!where?.id || c.id === where.id) && (!where?.schoolId || c.schoolId === where.schoolId)) {
            Object.assign(c, data);
            count++;
          }
        }
        return { count };
      })
    },
    staffProfile: {
      findUnique: vi.fn(async ({ where }) => staffProfiles.find(p => p.id === where.id) || null),
      findFirst: vi.fn(async ({ where }) => staffProfiles.find(p => (!where?.id || p.id === where.id) && (!where?.schoolId || p.schoolId === where.schoolId)) || null),
      findMany: vi.fn(async ({ where } = {}) => staffProfiles.filter(p => {
        if (where?.schoolId && p.schoolId !== where.schoolId) return false;
        if (where?.id?.in && !where.id.in.includes(p.id)) return false;
        return true;
      }).map(p => ({ status: 'Active', ...p }))),
      update: vi.fn(async ({ where, data }) => {
        const targetId = where?.id || where?.schoolId_id?.id;
        const p = staffProfiles.find(item => item.id === targetId);
        if (p) {
          if (data.assignedClassId !== undefined) p.assignedClassId = data.assignedClassId;
          if (data.customData !== undefined) p.customData = data.customData;
        }
        return p;
      })
    }
  };
}

describe('section-teacher many-to-many helper', () => {
  const schoolId = 'school-1';
  const class11Id = 'class-11';
  const sec11A = 'sec-11a';
  const sec11B = 'sec-11b';
  const lalithaId = 'staff-lalitha';
  const darunId = 'staff-darun';

  let tx;

  beforeEach(() => {
    tx = createMockTx(
      [],
      [
        { id: sec11A, schoolId, classId: class11Id, classTeacherId: null },
        { id: sec11B, schoolId, classId: class11Id, classTeacherId: null }
      ],
      [{ id: class11Id, schoolId, classTeacherId: null }],
      [
        { id: lalithaId, schoolId, assignedClassId: null, customData: {} },
        { id: darunId, schoolId, assignedClassId: null, customData: {} }
      ]
    );
  });

  it('allows two teachers (Lalitha and Darun) to be assigned to the same section without unassigning either', async () => {
    await addSectionClassTeacher(tx, schoolId, sec11A, lalithaId);
    await addSectionClassTeacher(tx, schoolId, sec11A, darunId);

    const links11A = tx._state.links.filter(l => l.sectionId === sec11A).map(l => l.staffId);
    expect(links11A).toEqual([lalithaId, darunId]);
    expect(tx._state.sections.find(s => s.id === sec11A).classTeacherId).toBe(lalithaId);
    expect(tx._state.staffProfiles.find(p => p.id === lalithaId).customData.assignments.assignedSectionIds).toEqual([sec11A]);
    expect(tx._state.staffProfiles.find(p => p.id === darunId).customData.assignments.assignedSectionIds).toEqual([sec11A]);
  });

  it('allows one teacher to head multiple sections (11-A and 11-B) without unassigning other sections', async () => {
    await setStaffClassTeacherSections(tx, schoolId, lalithaId, [sec11A, sec11B]);

    const lalithaLinks = tx._state.links.filter(l => l.staffId === lalithaId).map(l => l.sectionId);
    expect(lalithaLinks).toEqual([sec11A, sec11B]);
    expect(tx._state.sections.find(s => s.id === sec11A).classTeacherId).toBe(lalithaId);
    expect(tx._state.sections.find(s => s.id === sec11B).classTeacherId).toBe(lalithaId);
    expect(tx._state.staffProfiles.find(p => p.id === lalithaId).customData.assignments.assignedSectionIds).toEqual([sec11A, sec11B]);
  });

  it('removing one teacher from a co-headed section keeps the remaining teacher and updates primary classTeacherId', async () => {
    await setSectionClassTeachers(tx, schoolId, sec11A, [lalithaId, darunId]);
    await removeSectionClassTeacher(tx, schoolId, sec11A, lalithaId);

    const links11A = tx._state.links.filter(l => l.sectionId === sec11A).map(l => l.staffId);
    expect(links11A).toEqual([darunId]);
    expect(tx._state.sections.find(s => s.id === sec11A).classTeacherId).toBe(darunId);
    expect(tx._state.staffProfiles.find(p => p.id === lalithaId).assignedClassId).toBeNull();
    expect(tx._state.staffProfiles.find(p => p.id === darunId).assignedClassId).toBe(class11Id);
    expect(tx._state.staffProfiles.find(p => p.id === darunId).customData.assignments.assignedSectionIds).toEqual([sec11A]);
  });

  it('legacy setSectionClassTeacher wrapper adds a teacher additively without clearing co-teachers', async () => {
    await setSectionClassTeacher(tx, schoolId, sec11A, lalithaId);
    await setSectionClassTeacher(tx, schoolId, sec11A, darunId);

    const links11A = tx._state.links.filter(l => l.sectionId === sec11A).map(l => l.staffId);
    expect(links11A).toEqual([lalithaId, darunId]);
  });
});
