import { describe, it, expect, vi, beforeEach } from 'vitest';
import * as homeworkRepository from './homework.repository.js';

describe('Homework Repository P2022 created_by_id resilience', () => {
  const schoolId = '11111111-1111-4111-8111-111111111111';
  const classId = '22222222-2222-4222-8222-222222222222';
  const subjectId = '33333333-3333-4333-8333-333333333333';
  const homeworkId = '44444444-4444-4444-8444-444444444444';

  let txMock;

  beforeEach(() => {
    txMock = {
      homeworkAssignment: {
        count: vi.fn().mockResolvedValue(1),
        findMany: vi.fn().mockResolvedValue([{ id: homeworkId, title: 'HW 1' }]),
        findFirst: vi.fn().mockResolvedValue({ id: homeworkId, title: 'HW 1' }),
        create: vi.fn().mockResolvedValue({ id: homeworkId, title: 'HW 1' }),
        update: vi.fn().mockResolvedValue({ id: homeworkId, title: 'HW 1' }),
        delete: vi.fn().mockResolvedValue({ id: homeworkId })
      }
    };
  });

  it('findHomeworkList uses explicit select without createdById so missing DB column cannot cause 500', async () => {
    const res = await homeworkRepository.findHomeworkList(schoolId, { limit: 100 }, txMock);
    expect(res.total).toBe(1);
    expect(res.homeworks).toHaveLength(1);
    const callArg = txMock.homeworkAssignment.findMany.mock.calls[0][0];
    expect(callArg.select).toBeDefined();
    expect(callArg.include).toBeUndefined();
    expect(callArg.select.createdById).toBeUndefined();
  });

  it('findHomeworkById and createHomework recover gracefully if Postgres raises P2022 for created_by_id', async () => {
    const p2022Error = Object.assign(
      new Error('The column `homework_assignments.created_by_id` does not exist in the current database.'),
      { code: 'P2022' }
    );

    txMock.homeworkAssignment.findFirst
      .mockRejectedValueOnce(p2022Error)
      .mockResolvedValueOnce({ id: homeworkId, title: 'HW 1' });

    const found = await homeworkRepository.findHomeworkById(schoolId, homeworkId, txMock);
    expect(found).toEqual({ id: homeworkId, title: 'HW 1' });

    const created = await homeworkRepository.createHomework(
      schoolId,
      { title: 'New HW', classId, subjectId, createdById: '55555555-5555-4555-8555-555555555555', dueDate: '2026-12-20' },
      txMock
    );
    expect(created).toEqual({ id: homeworkId, title: 'HW 1' });
    const createArg = txMock.homeworkAssignment.create.mock.calls[0][0];
    expect(createArg.data.createdById).toBeUndefined();
    expect(createArg.select.createdById).toBeUndefined();
  });

  it('findHomeworkById and createHomework recover gracefully if stale Prisma client rejects createdById', async () => {
    vi.resetModules();
    const freshRepo = await import('./homework.repository.js');

    const unknownFieldError = new Error(
      "Invalid `prisma.homeworkAssignment.findFirst()` invocation:\n\nUnknown field `createdById` for select statement on model `HomeworkAssignment`."
    );
    const unknownArgError = new Error(
      "Invalid `prisma.homeworkAssignment.create()` invocation:\n\nUnknown argument `createdById`. Available options are marked with ?."
    );

    txMock.homeworkAssignment.findFirst
      .mockRejectedValueOnce(unknownFieldError)
      .mockResolvedValueOnce({ id: homeworkId, title: 'HW 1' });

    const found = await freshRepo.findHomeworkById(schoolId, homeworkId, txMock);
    expect(found).toEqual({ id: homeworkId, title: 'HW 1' });

    // Test fresh instance for createHomework hitting Unknown argument `createdById` directly
    vi.resetModules();
    const freshRepo2 = await import('./homework.repository.js');
    txMock.homeworkAssignment.create
      .mockRejectedValueOnce(unknownArgError)
      .mockResolvedValueOnce({ id: homeworkId, title: 'HW 2' });

    const created = await freshRepo2.createHomework(
      schoolId,
      { title: 'HW 2', classId, subjectId, createdById: '55555555-5555-4555-8555-555555555555', dueDate: '2026-12-20' },
      txMock
    );
    expect(created).toEqual({ id: homeworkId, title: 'HW 2' });
    expect(txMock.homeworkAssignment.create).toHaveBeenCalledTimes(2);
    const fallbackArg = txMock.homeworkAssignment.create.mock.calls[1][0];
    expect(fallbackArg.data.createdById).toBeUndefined();
    expect(fallbackArg.select.createdById).toBeUndefined();
  });
});
