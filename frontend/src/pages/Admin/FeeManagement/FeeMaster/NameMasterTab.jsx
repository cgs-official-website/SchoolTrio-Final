import React, { useState } from 'react';
import toast from 'react-hot-toast';
import usePermissions from '../../../../hooks/usePermissions';
import {
  MasterHeader, InlineFormPanel, FormField, inputClass,
  MasterTable, ConfirmDelete, useMasterList
} from './components';

export default function NameMasterTab({ label, fetcher, create, update, remove }) {
  const { canCreate, canEdit, canDelete } = usePermissions();
  const list = useMasterList({ fetcher, errorMessage: `Failed to load ${label} list.` });

  const [form, setForm] = useState(null); // null = closed
  const [saving, setSaving] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [deleting, setDeleting] = useState(false);

  const handleSubmit = async (e) => {
    e.preventDefault();
    const name = form.name.trim();
    if (!name) {
      toast.error(`${label} name is required.`);
      return;
    }
    setSaving(true);
    try {
      if (form.id) await update(form.id, { name });
      else await create({ name });
      toast.success(`${label} ${form.id ? 'updated' : 'added'}.`);
      setForm(null);
      await list.reload();
    } catch (error) {
      toast.error(error.message || `Failed to save ${label}.`);
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    setDeleting(true);
    try {
      await remove(deleteTarget.id);
      toast.success(`${label} deleted.`);
      setDeleteTarget(null);
      await list.reload();
    } catch (error) {
      toast.error(error.message || `Failed to delete ${label}.`);
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div>
      <MasterHeader
        title={`${label} List`}
        searchValue={list.search}
        onSearchChange={list.setSearch}
        searchPlaceholder={`Type ${label.toLowerCase()} name`}
        addLabel={`Add ${label}`}
        onAdd={() => setForm({ id: null, name: '' })}
        canAdd={canCreate('fees')}
        addDisabled={Boolean(form) && !form.id}
      />

      {form && (
        <InlineFormPanel
          title={label}
          onSubmit={handleSubmit}
          onCancel={() => setForm(null)}
          saving={saving}
          submitLabel={form.id ? 'Update' : 'Add'}
          columns={1}
        >
          <FormField label={`${label} Name`} required>
            <input
              type="text"
              autoFocus
              maxLength={150}
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
              placeholder={`${label} name`}
              className={inputClass}
            />
          </FormField>
        </InlineFormPanel>
      )}

      <MasterTable
        columns={[{ key: 'name', label: `${label} Name`, sortable: true, className: 'font-semibold' }]}
        rows={list.rows}
        loading={list.loading}
        sortBy={list.sortBy}
        order={list.order}
        onSort={list.handleSort}
        pagination={list.pagination}
        onPageChange={list.setPage}
        onEdit={(row) => setForm({ id: row.id, name: row.name })}
        onDelete={setDeleteTarget}
        canEdit={canEdit('fees')}
        canDelete={canDelete('fees')}
        emptyTitle="No records found"
      />

      <ConfirmDelete
        open={Boolean(deleteTarget)}
        title={`Delete ${label.toLowerCase()}?`}
        message={deleteTarget ? `"${deleteTarget.name}" will be permanently removed.` : ''}
        deleting={deleting}
        onConfirm={handleDelete}
        onCancel={() => setDeleteTarget(null)}
      />
    </div>
  );
}