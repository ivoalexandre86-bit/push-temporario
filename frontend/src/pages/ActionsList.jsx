import { Fragment, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, downloadFile } from '../api/client';
import { useActionFilters } from '../hooks/useActionFilters';
import FilterBar from '../components/FilterBar';
import { ClearFiltersButton, FilterToggleButton, useFiltersCollapsed } from '../components/FilterPanel';
import StatusChip from '../components/StatusChip';
import ColumnChooser, { usePersistentColumns, SortHeader, Chevron } from '../components/ColumnChooser';
import ActionFormModal from '../components/ActionFormModal';
import ProjectListsModal from '../components/ProjectListsModal';
import QuickActionForm, { QuickActionRow } from '../components/QuickActionForm';
import KpiCard from '../components/KpiCard';
import AttachmentsMenu from '../components/AttachmentsMenu';
import BulkActionBar from '../components/BulkActionBar';
import { Loading, ErrorState, EmptyState } from '../components/Loading';
import { formatDate, formatHours } from '../utils/format';
import { FLAG_LABELS, PERMISSIONS, STATUSES, STATUS_META, GRID_STATUS_COLORS } from '../utils/constants';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { useCatalogs } from '../hooks/useCatalogs';
import { useProjectLists } from '../hooks/useProjectLists';
import { ActionRowCells } from '../components/ActionGridCells';

const COLUMNS = [
  { key: 'id', label: 'ID', sortKey: 'business_id', width: 'w-16', locked: true },
  { key: 'project', label: 'Projeto', sortKey: 'project_name' },
  { key: 'refMonth', label: 'Mês Ref.', sortKey: 'ref_month' },
  { key: 'area', label: 'Área/Processo', sortKey: 'area_name' },
  { key: 'description', label: 'Ação' },
  { key: 'responsibleName', label: 'Responsável' },
  { key: 'plannedHours', label: 'Horas Plan.', numeric: true },
  { key: 'actualHours', label: 'Horas Reais', numeric: true },
  { key: 'varianceHours', label: 'Variação', numeric: true },
  { key: 'startDate', label: 'Início', sortKey: 'start_date' },
  { key: 'dueDate', label: 'Prazo/Fim', sortKey: 'due_date' },
  { key: 'status', label: 'Status', sortKey: 'status' },
  { key: 'updatedAt', label: 'Atualizado', sortKey: 'updated_at' },
];

const STATUS_KPI_TONES = { ANDAMENTO: 'blue', 'EM ESTUDO': 'amber', 'CONCLUÍDO': 'green', CANCELADO: 'red' };

const LOCKED_COLUMNS = COLUMNS.filter((c) => c.locked).map((c) => c.key);

export default function ActionsList() {
  const { user, hasPermission, canCreateActionIn, canEditAction } = useAuth();
  const toast = useToast();
  const catalogs = useCatalogs();
  const { listsFor } = useProjectLists();
  const { filters, setFilters, clearAll, activeCount, asQueryString } = useActionFilters();
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [sortBy, setSortBy] = useState('business_id');
  const [sortDir, setSortDir] = useState('asc');
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [showNew, setShowNew] = useState(false);
  const [showLists, setShowLists] = useState(false);
  // uuid of the action whose inline "nova ação" form is open (one at a time).
  const [quickFrom, setQuickFrom] = useState(null);
  const [reloadKey, setReloadKey] = useState(0);
  // Actions checked for a bulk update, by uuid (kept while paging, cleared
  // when the filters change).
  const [selected, setSelected] = useState(() => new Map());
  // Set before a reload that follows an inline edit, so the grid stays on screen.
  const quietReload = useRef(false);
  const canCreateInProject = (projectId) => canCreateActionIn(catalogs.projects.find((p) => String(p.id) === String(projectId)));
  const [filtersCollapsed, toggleFilters] = useFiltersCollapsed();
  const [visibleCols, setVisibleCols] = usePersistentColumns('acoes.grid.columns', COLUMNS, LOCKED_COLUMNS);
  const navigate = useNavigate();
  const defaultProjectId = filters.projectId?.length === 1 ? filters.projectId[0] : undefined;
  const canCreate = defaultProjectId ? canCreateInProject(defaultProjectId) : catalogs.projects.some(canCreateActionIn);
  // When this screen shows a single project (opening a project lands here),
  // offer its painel and its Listas.
  const cameFromProject = new URLSearchParams(asQueryString).get('projectId');
  const backToProjectId = cameFromProject && !cameFromProject.includes(',') ? cameFromProject : defaultProjectId;

  useEffect(() => { setPage(1); setSelected(new Map()); }, [asQueryString]);

  useEffect(() => {
    let cancelled = false;
    if (!quietReload.current) setLoading(true);
    quietReload.current = false;
    const qs = new URLSearchParams(asQueryString);
    qs.set('page', page);
    qs.set('pageSize', pageSize);
    qs.set('sortBy', sortBy);
    qs.set('sortDir', sortDir);
    api.get(`/actions?${qs.toString()}`)
      .then((d) => { if (!cancelled) setData(d); })
      .catch((e) => { if (!cancelled) setError(e.message); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [asQueryString, page, pageSize, sortBy, sortDir, reloadKey]);

  // A row can only be moved to a project where the user may add actions.
  const gridCatalogs = { ...catalogs, projects: catalogs.projects.filter(canCreateActionIn) };
  const canEditAny = hasPermission(PERMISSIONS.ACTIONS_EDIT_ANY);
  const canEditAssigned = hasPermission(PERMISSIONS.ACTIONS_EDIT_ASSIGNED);
  const canEditRow = canEditAction;

  // Inline edit from the grid: save, show the new values at once, then refresh
  // quietly so KPIs, flags and the order follow. Resolves to false on error.
  const saveInline = async (item, patch) => {
    try {
      const updated = await api.patch(`/actions/${item.id}`, patch);
      setData((d) => (d ? { ...d, items: d.items.map((it) => (it.uuid === item.uuid ? { ...it, ...updated } : it)) } : d));
      toast.success(`Ação #${item.id} atualizada.`);
      quietReload.current = true;
      setReloadKey((k) => k + 1);
      return true;
    } catch (err) {
      toast.error(err.message);
      return false;
    }
  };

  // Horas reais typed in the grid: the backend stores the difference as one
  // approved adjustment entry (Admin / Gerente de Projeto only).
  const canEditActualHours = ['ADMIN', 'PROJECT_MANAGER'].includes(user?.role);
  const saveActualHoursInline = async (item, actualHours) => {
    try {
      const updated = await api.put(`/actions/${item.id}/actual-hours`, { actualHours });
      setData((d) => (d ? { ...d, items: d.items.map((it) => (it.uuid === item.uuid ? { ...it, ...updated } : it)) } : d));
      toast.success(`Horas reais da ação #${item.id} atualizadas.`);
      quietReload.current = true;
      setReloadKey((k) => k + 1);
      return true;
    } catch (err) {
      toast.error(err.message);
      return false;
    }
  };

  // Keep the checked actions' data current (status, responsável...) after a reload.
  useEffect(() => {
    if (!data?.items) return;
    setSelected((m) => {
      if (!m.size || !data.items.some((it) => m.has(it.uuid))) return m;
      const next = new Map(m);
      for (const it of data.items) if (next.has(it.uuid)) next.set(it.uuid, it);
      return next;
    });
  }, [data]);

  const editableItems = (data?.items || []).filter(canEditRow);
  const canBulk = canEditAny || canEditAssigned;
  const allPageSelected = editableItems.length > 0 && editableItems.every((it) => selected.has(it.uuid));
  const somePageSelected = editableItems.some((it) => selected.has(it.uuid));

  const toggleSelected = (item) => setSelected((m) => {
    const next = new Map(m);
    if (next.has(item.uuid)) next.delete(item.uuid); else next.set(item.uuid, item);
    return next;
  });
  const togglePage = () => setSelected((m) => {
    const next = new Map(m);
    for (const it of editableItems) {
      if (allPageSelected) next.delete(it.uuid); else next.set(it.uuid, it);
    }
    return next;
  });

  // After a bulk update only the actions that failed stay checked.
  const handleBulkDone = ({ updated, unchanged, errors }) => {
    const failed = new Set(errors.map((e) => e.id));
    setSelected((m) => new Map([...m].filter(([, it]) => failed.has(it.id))));
    const parts = [];
    if (updated) parts.push(`${updated} ${updated === 1 ? 'ação atualizada' : 'ações atualizadas'}`);
    if (unchanged) parts.push(`${unchanged} já ${unchanged === 1 ? 'estava' : 'estavam'} com esse valor`);
    if (parts.length) toast.success(`${parts.join(', ')}.`);
    if (errors.length) toast.error(`${errors.length} não ${errors.length === 1 ? 'pôde' : 'puderam'} ser atualizada(s). Veja o motivo na barra.`);
    quietReload.current = true;
    setReloadKey((k) => k + 1);
  };

  const handleQuickCreated = () => { setQuickFrom(null); setReloadKey((k) => k + 1); };

  const toggleSort = (col) => {
    if (!col.sortKey) return;
    if (sortBy === col.sortKey) setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    else { setSortBy(col.sortKey); setSortDir('asc'); }
  };

  const handleExport = async (format) => {
    try {
      await downloadFile(`/actions/export?format=${format}&${asQueryString}`, `acoes.${format}`);
    } catch (err) {
      alert(err.message);
    }
  };

  const cols = COLUMNS.filter((c) => visibleCols.includes(c.key));

  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
        <div className="flex items-center gap-2">
          {backToProjectId && (
            <button onClick={() => navigate(`/projetos/${backToProjectId}`)} className="px-3 py-1.5 rounded-md border border-gray-300 text-sm text-gray-700 hover:bg-gray-50">
              ← Painel do projeto
            </button>
          )}
          <h1 className="text-xl font-bold text-gray-900">Ações</h1>
        </div>
        <div className="flex items-center gap-2">
          <FilterToggleButton collapsed={filtersCollapsed} onToggle={toggleFilters} activeCount={activeCount} />
          <ClearFiltersButton onClear={clearAll} activeCount={activeCount} />
          <button onClick={() => handleExport('csv')} className="px-3 py-1.5 rounded-md border border-gray-300 text-sm text-gray-700 hover:bg-gray-50">CSV</button>
          <button onClick={() => handleExport('xlsx')} className="px-3 py-1.5 rounded-md border border-gray-300 text-sm text-gray-700 hover:bg-gray-50">XLSX</button>
          {backToProjectId && hasPermission(PERMISSIONS.AREAS_MANAGE) && (
            <button onClick={() => setShowLists(true)} className="px-3 py-1.5 rounded-md border border-gray-300 text-sm text-gray-700 hover:bg-gray-50">
              Listas do projeto
            </button>
          )}
          {canCreate && (
            <button onClick={() => setShowNew(true)} className="px-3 py-1.5 rounded-md bg-blue-600 text-white text-sm font-medium hover:bg-blue-700">
              + Nova ação
            </button>
          )}
        </div>
      </div>

      {data?.statusCounts && (
        <ActionStatusKpis counts={data.statusCounts} selected={filters.status} onSelect={(status) => setFilters({ status })} />
      )}

      {/* Filters live behind the "Filtros" button (minimized by default); the
          KPIs take their place at the top of the page. */}
      {!filtersCollapsed && (
        <FilterBar filters={filters} setFilters={setFilters} clearAll={clearAll} activeCount={activeCount} collapsed={false} onToggle={toggleFilters} />
      )}

      {canBulk && selected.size > 0 && (
        <BulkActionBar selected={selected} people={catalogs.people} onClear={() => setSelected(new Map())} onDone={handleBulkDone} />
      )}

      {loading && <Loading />}
      {error && !loading && <ErrorState message={error} />}
      {data && !loading && data.items.length === 0 && (
        <EmptyState title="Nenhuma ação encontrada" description="Ajuste os filtros ou crie uma nova ação." />
      )}

      {data && !loading && data.items.length > 0 && (
        <>
          {/* Desktop table */}
          <div className="hidden md:block dg">
            <div className="overflow-x-auto scrollbar-thin">
              <table>
                <thead>
                  <tr>
                    {canBulk && (
                      <th scope="col" className="dg-check">
                        <input
                          type="checkbox"
                          checked={allPageSelected}
                          ref={(el) => { if (el) el.indeterminate = somePageSelected && !allPageSelected; }}
                          onChange={togglePage}
                          disabled={editableItems.length === 0}
                          aria-label="Selecionar todas as ações desta página"
                          title="Selecionar todas as ações desta página"
                        />
                      </th>
                    )}
                    {cols.map((c) => (
                      <th key={c.key} scope="col" className={`${c.width || ''} ${c.numeric ? 'num' : ''}`}>
                        {c.sortKey
                          ? <SortHeader label={c.label} active={sortBy === c.sortKey} dir={sortDir} onClick={() => toggleSort(c)} />
                          : c.label}
                      </th>
                    ))}
                    <th scope="col" className="num" style={{ width: '3rem' }}>
                      <ColumnChooser columns={COLUMNS} visible={visibleCols} onChange={setVisibleCols} locked={LOCKED_COLUMNS} />
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {data.items.map((item) => (
                    <Fragment key={item.uuid}>
                    <tr
                      className={`cursor-pointer ${selected.has(item.uuid) ? 'dg-selected' : ''}`}
                      style={{ '--row-accent': GRID_STATUS_COLORS[item.status] || '#334155' }}
                      onClick={() => navigate(`/acoes/${item.id}`)}
                    >
                      {canBulk && (
                        <td className="dg-check" onClick={(e) => e.stopPropagation()}>
                          {canEditRow(item) && (
                            <input
                              type="checkbox"
                              checked={selected.has(item.uuid)}
                              onChange={() => toggleSelected(item)}
                              aria-label={`Selecionar ação #${item.id}`}
                            />
                          )}
                        </td>
                      )}
                      {visibleCols.includes('id') && <td className="font-mono muted">#{item.id}</td>}
                      <ActionRowCells
                        item={item}
                        show={(key) => visibleCols.includes(key)}
                        canEdit={canEditRow(item)}
                        save={(patch) => saveInline(item, patch)}
                        saveActualHours={canEditActualHours ? (h) => saveActualHoursInline(item, h) : undefined}
                        catalogs={gridCatalogs}
                        listsFor={listsFor}
                      />
                      {visibleCols.includes('updatedAt') && <td className="whitespace-nowrap muted tabular-nums">{formatDate(item.updatedAt)}</td>}
                      <td className="num whitespace-nowrap">
                        <AttachmentsMenu actionId={item.id} count={item.attachmentCount} />
                        {canCreateInProject(item.project.id) && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setQuickFrom((u) => (u === item.uuid ? null : item.uuid));
                            }}
                            className="dg-chevron dg-add"
                            title="Adicionar nova ação a partir desta"
                            aria-label={`Adicionar nova ação a partir da ação #${item.id}`}
                            aria-expanded={quickFrom === item.uuid}
                          >
                            +
                          </button>
                        )}
                        <span className="dg-chevron" aria-hidden="true"><Chevron /></span>
                      </td>
                    </tr>
                    {quickFrom === item.uuid && (
                      <QuickActionRow source={item} visibleCols={visibleCols} checkboxColumn={canBulk} onCreated={handleQuickCreated} onCancel={() => setQuickFrom(null)} />
                    )}
                    </Fragment>
                  ))}
                </tbody>
                {data.hoursTotals && (
                  <tfoot>
                    <GridTotalsRow cols={cols} checkboxColumn={canBulk} totals={data.hoursTotals} count={data.total} />
                  </tfoot>
                )}
              </table>
            </div>
          </div>

          {/* Mobile cards */}
          <div className="md:hidden space-y-3">
            {data.items.map((item) => (
              <div key={item.uuid}>
              <button onClick={() => navigate(`/acoes/${item.id}`)} className={`w-full text-left bg-white border rounded-xl p-4 ${selected.has(item.uuid) ? 'border-blue-500 ring-1 ring-blue-500' : 'border-[var(--color-border)]'}`}>
                <div className="flex justify-between items-start gap-2 mb-1">
                  <span className="font-mono text-xs text-gray-400">#{item.id}</span>
                  <StatusChip status={item.status} />
                </div>
                <p className="font-medium text-gray-900 text-sm mb-1 line-clamp-2">{item.description}</p>
                <p className="text-xs text-gray-500 mb-2">{item.project.name} · {item.area.name}</p>
                <div className="flex justify-between text-xs text-gray-500">
                  <span>{item.responsibleName || 'Sem responsável'}</span>
                  <span className={item.overdue ? 'text-red-600 font-semibold' : ''}>{formatDate(item.dueDate || item.completionDate)}</span>
                </div>
                {item.flags.length > 0 && (
                  <div className="flex flex-wrap gap-1 mt-2">
                    {item.flags.map((f) => (
                      <span key={f} className="text-[10px] px-1.5 py-0.5 rounded bg-amber-50 text-amber-700 border border-amber-200">{FLAG_LABELS[f] || f}</span>
                    ))}
                  </div>
                )}
              </button>
              <div className="flex items-center justify-between">
                {canBulk && canEditRow(item) && (
                  <label className="mt-1 text-xs text-gray-600 px-2 py-1 inline-flex items-center gap-1.5">
                    <input type="checkbox" checked={selected.has(item.uuid)} onChange={() => toggleSelected(item)} aria-label={`Selecionar ação #${item.id}`} />
                    Selecionar
                  </label>
                )}
                {canCreateInProject(item.project.id) && quickFrom !== item.uuid ? (
                  <button onClick={() => setQuickFrom(item.uuid)} className="mt-1 text-xs text-blue-700 font-medium px-2 py-1">
                    + Nova ação a partir desta
                  </button>
                ) : <span />}
                <AttachmentsMenu actionId={item.id} count={item.attachmentCount} withLabel className="mt-1 text-xs text-blue-700 font-medium px-2 py-1 inline-flex items-center gap-1" />
              </div>
              {quickFrom === item.uuid && (
                <div className="mt-2 border border-[var(--color-border)] rounded-xl">
                  <QuickActionForm source={item} onCreated={handleQuickCreated} onCancel={() => setQuickFrom(null)} />
                </div>
              )}
              </div>
            ))}
          </div>

          {data.hoursTotals && (
            <div className="md:hidden mt-3 bg-white border border-[var(--color-border)] rounded-xl p-3 text-sm flex justify-between gap-2">
              <span className="font-semibold text-gray-900">Total ({data.total})</span>
              <span className="text-gray-700 tabular-nums">Plan. {formatHours(data.hoursTotals.planned)} · Reais {formatHours(data.hoursTotals.actual)}</span>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2 mt-4">
            <p className="text-sm text-gray-500">
              {data.total} ações · página {data.page} de {data.totalPages || 1}
            </p>
            <div className="flex items-center gap-2">
              <select value={pageSize} onChange={(e) => setPageSize(Number(e.target.value))} className="input !w-auto py-1">
                {[10, 25, 50, 100].map((n) => <option key={n} value={n}>{n} por página</option>)}
              </select>
              <button disabled={page <= 1} onClick={() => setPage((p) => p - 1)} className="px-3 py-1.5 rounded-md border border-gray-300 text-sm disabled:opacity-40">Anterior</button>
              <button disabled={page >= data.totalPages} onClick={() => setPage((p) => p + 1)} className="px-3 py-1.5 rounded-md border border-gray-300 text-sm disabled:opacity-40">Próxima</button>
            </div>
          </div>
        </>
      )}

      {backToProjectId && <ProjectListsModal open={showLists} projectId={backToProjectId} onClose={() => setShowLists(false)} />}
      <ActionFormModal open={showNew} onClose={() => setShowNew(false)} onCreated={() => { setPage(1); setReloadKey((k) => k + 1); }} defaultProjectId={defaultProjectId} />
    </div>
  );
}

/**
 * Footer of the Ações grid: totals of horas planejadas / reais / variação for
 * every action matching the filters (all pages), aligned under their columns.
 */
function GridTotalsRow({ cols, checkboxColumn, totals, count }) {
  const values = { plannedHours: totals.planned, actualHours: totals.actual, varianceHours: totals.variance };
  const label = "Total";
  return (
    <tr className="dg-total">
      {checkboxColumn && <td />}
      {cols.map((c, i) => {
        if (c.key in values) {
          const v = values[c.key];
          return (
            <td key={c.key} className={`num tabular-nums ${c.key === 'varianceHours' && v > 0 ? 'danger' : ''}`}>
              {formatHours(v)}
            </td>
          );
        }
        if (i === 0) return <td key={c.key} className="whitespace-nowrap">{label}</td>;
        return <td key={c.key} />;
      })}
      <td />
    </tr>
  );
}

/** Clickable KPI per action status; counts ignore the status filter itself. */
function ActionStatusKpis({ counts, selected, onSelect }) {
  const total = STATUSES.reduce((sum, st) => sum + (counts[st] || 0), 0);
  return (
    <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3 mb-4">
      <KpiCard
        label="Ações"
        value={total}
        onClick={() => onSelect([])}
        active={selected.length === 0}
        sublabel={selected.length === 0 ? 'Todos os status' : 'Mostrar todos'}
      />
      {STATUSES.map((status) => {
        const on = selected.includes(status);
        return (
          <KpiCard
            key={status}
            label={STATUS_META[status]?.label || status}
            value={counts[status] ?? 0}
            tone={STATUS_KPI_TONES[status]}
            // Click filters the grid by this status; clicking it again removes the filter.
            onClick={() => onSelect(on && selected.length === 1 ? [] : [status])}
            active={on}
            sublabel={on ? 'Filtro ativo' : undefined}
          />
        );
      })}
    </div>
  );
}
