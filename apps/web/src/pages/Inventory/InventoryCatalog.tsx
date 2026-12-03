import { useState } from 'react'
import { query } from '../Projects/api'
import { Dialog, Empty, Failure, Pending } from '../Projects/components'
import { useQuery } from '../Projects/project-hooks'
import { Choices, Table } from './InventoryStock'
import {
  decodeAttributes,
  decodeBatches,
  decodeCategories,
  decodeMaterials,
  decodeSuppliers,
} from './inventory-options'
import {
  displayDate,
  inventoryLink,
  mutation,
  permissions,
  useInventoryForm,
  value,
  type Batch,
  type Category,
  type Material,
  type WorkspaceProps,
} from './inventory-api'

type Editor =
  | { kind: 'material'; material?: Material }
  | { kind: 'category'; category?: Category }
  | { kind: 'batch'; batch?: Batch }
  | { kind: 'attribute' }

export function InventoryCatalog(props: WorkspaceProps) {
  const { access, scope, revision, context } = props
  const [companyId, setCompanyId] = useState(scope.companyId ?? '')
  const [search, setSearch] = useState('')
  const [editor, setEditor] = useState<Editor>()
  const materials = useQuery(access, '/materials', revision, {
    keepDataOnRefresh: true,
    decode: decodeMaterials,
  })
  const categories = useQuery(access, '/material-categories', revision, {
    keepDataOnRefresh: true,
    decode: decodeCategories,
  })
  const companyCan = (code: string, company?: string) =>
    context.companyCapabilities.some(
      (grant) =>
        grant.code === code && (!company || grant.companyId === company),
    )
  const canRead = companyCan(permissions.batchRead, companyId)
  const canCreate =
    !!companyId && companyCan(permissions.batchCreate, companyId)
  const batches = useQuery(
    access,
    canRead ? '/material-batches' + query({ companyId }) : undefined,
    revision,
    { keepDataOnRefresh: true, decode: decodeBatches },
  )
  const matches = (text: string) =>
    text.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase())
  return (
    <div className="inv-stack">
      <section className="inv-panel">
        <div className="inv-section-head">
          <h2>Material catalog</h2>
          {context.canManageCatalog && (
            <div className="inv-actions">
              <button
                type="button"
                className="pm-primary"
                disabled={!categories?.data}
                onClick={() => setEditor({ kind: 'material' })}
              >
                New material
              </button>
              <button
                type="button"
                onClick={() => setEditor({ kind: 'category' })}
              >
                New category
              </button>
              <button
                type="button"
                onClick={() => setEditor({ kind: 'attribute' })}
              >
                New attribute
              </button>
            </div>
          )}
        </div>
        <label>
          Search catalog
          <input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            type="search"
            placeholder="Name, code or category"
          />
        </label>
        <Failure error={materials?.error ?? categories?.error} />
        {(!materials || !categories) && <Pending />}
        {materials?.data && (
          <Table
            label="Materials"
            headings={[
              'Material',
              'Category',
              'Unit',
              'Specifications',
              'Status',
              'Actions',
            ]}
          >
            {materials.data
              .filter((row) =>
                matches([row.name, row.code, row.category.name].join(' ')),
              )
              .map((r) => (
                <tr key={r.id}>
                  <th scope="row">
                    {r.name}
                    <small>{r.code}</small>
                    {r.description && <small>{r.description}</small>}
                  </th>
                  <td>{r.category.name}</td>
                  <td>{r.baseUnit}</td>
                  <td>
                    {r.materialAttributeValues?.map((item) => {
                      const attribute = r.category.categoryAttributes.find(
                        ({ attributeId }) => attributeId === item.attributeId,
                      )?.attribute
                      return (
                        <div key={item.attributeId}>
                          {attribute?.name ?? 'Attribute'} ·{' '}
                          {String(item.value)} {attribute?.unit}
                        </div>
                      )
                    })}
                  </td>
                  <td>{r.isActive ? 'Active' : 'Inactive'}</td>
                  <td className="inv-actions">
                    <a
                      href={inventoryLink('stock', {
                        ...scope,
                        materialId: r.id,
                      })}
                    >
                      View stock
                    </a>
                    {context.canManageCatalog && (
                      <button
                        type="button"
                        onClick={() =>
                          setEditor({ kind: 'material', material: r })
                        }
                      >
                        Edit
                      </button>
                    )}
                  </td>
                </tr>
              ))}
          </Table>
        )}
        <h3>Categories and attributes</h3>
        {categories?.data?.length ? (
          <Table
            label="Categories and attributes"
            headings={['Category', 'Attributes', 'Status', 'Actions']}
          >
            {categories.data.map((r) => (
              <tr key={r.id}>
                <th scope="row">
                  {r.name}
                  <small>{r.code}</small>
                </th>
                <td>
                  {r.categoryAttributes.map(
                    ({ attribute, isRequired, isHardConstraint }) => (
                      <div key={attribute.id}>
                        {attribute.name} · {attribute.dataType}
                        {isRequired ? ' · Required' : ''}
                        {isHardConstraint ? ' · Hard constraint' : ''}
                      </div>
                    ),
                  )}
                </td>
                <td>{r.isActive ? 'Active' : 'Inactive'}</td>
                <td>
                  {context.canManageCatalog && (
                    <button
                      type="button"
                      onClick={() =>
                        setEditor({ kind: 'category', category: r })
                      }
                    >
                      Edit category
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </Table>
        ) : (
          categories?.data && <Empty>No categories have been registered.</Empty>
        )}
      </section>

      <section className="inv-panel">
        <div className="inv-section-head">
          <h2>Material batches</h2>
          {canCreate && (
            <button
              className="pm-primary"
              type="button"
              onClick={() => setEditor({ kind: 'batch' })}
            >
              New batch
            </button>
          )}
        </div>
        <label>
          Batch owner
          <select
            value={companyId}
            onChange={(event) => setCompanyId(event.target.value)}
          >
            <option value="">All authorized batch owners</option>
            {context.companies
              .filter(
                (company) =>
                  (!scope.companyId || company.id === scope.companyId) &&
                  context.companyCapabilities.some(
                    (grant) =>
                      grant.companyId === company.id &&
                      [
                        permissions.batchRead,
                        permissions.batchCreate,
                        permissions.batchUpdate,
                      ].some((code) => code === grant.code),
                  ),
              )
              .map((company) => (
                <option key={company.id} value={company.id}>
                  {company.name}
                </option>
              ))}
          </select>
        </label>
        {!canRead && (
          <Empty>
            Company batch metadata is unavailable for this scope. Open a stock
            record to see authorized batch and condition details.
          </Empty>
        )}
        {canRead && !batches && <Pending />}
        {canRead && <Failure error={batches?.error} />}
        {batches?.data &&
          (batches.data.length ? (
            <Table
              label="Material batches"
              headings={[
                'Batch',
                'Material',
                'Supplier',
                'Manufactured',
                'Received',
                'Expires (UTC)',
                'Status',
                'Actions',
              ]}
            >
              {batches.data
                .filter((row) =>
                  matches(
                    [row.batchCode, row.material.name, row.material.code].join(
                      ' ',
                    ),
                  ),
                )
                .map((r) => (
                  <tr key={r.id}>
                    <th scope="row">{r.batchCode}</th>
                    <td>{r.material.name}</td>
                    <td>{r.supplier?.name ?? '—'}</td>
                    <td>{displayDate(r.manufacturedAt)}</td>
                    <td>{displayDate(r.receivedAt)}</td>
                    <td>{displayDate(r.expiresAt)}</td>
                    <td>{r.isActive ? 'Active' : 'Inactive'}</td>
                    <td className="inv-actions">
                      <a
                        href={inventoryLink('stock', {
                          ...scope,
                          batchId: r.id,
                        })}
                      >
                        Stock by location
                      </a>
                      {companyId &&
                        companyCan(permissions.batchUpdate, companyId) && (
                          <button
                            type="button"
                            onClick={() =>
                              setEditor({ kind: 'batch', batch: r })
                            }
                          >
                            Edit
                          </button>
                        )}
                    </td>
                  </tr>
                ))}
            </Table>
          ) : (
            <Empty>No batches are registered in this scope.</Empty>
          ))}
      </section>
      {editor && (
        <CatalogEditor
          {...props}
          editor={editor}
          companyId={companyId}
          materials={materials?.data ?? []}
          categories={categories?.data ?? []}
          close={() => setEditor(undefined)}
        />
      )}
    </div>
  )
}

function CatalogEditor({
  access,
  change,
  revision,
  editor,
  categories,
  materials,
  companyId,
  close,
}: WorkspaceProps & {
  editor: Editor
  categories: Category[]
  materials: Material[]
  companyId: string
  close: () => void
}) {
  const category = editor.kind === 'category' ? editor.category : undefined
  const material = editor.kind === 'material' ? editor.material : undefined
  const batch = editor.kind === 'batch' ? editor.batch : undefined
  const existing = category || material || batch
  const [categoryId, setCategoryId] = useState(material?.category.id ?? '')
  const categoryAttributes =
    categories.find(({ id }) => id === categoryId)?.categoryAttributes ?? []
  const [attributeType, setAttributeType] = useState('STRING')
  const [assignment, setAssignment] = useState(false)
  const definitions = useQuery(
    access,
    category ? '/material-categories/attributes' : undefined,
    revision,
    { decode: decodeAttributes },
  )
  const suppliers = useQuery(
    access,
    editor.kind === 'batch' && !batch
      ? '/material-batches/suppliers' + query({ companyId })
      : undefined,
    revision,
    { decode: decodeSuppliers },
  )
  const form = useInventoryForm(access, (message) => {
    change(message)
    close()
  })
  const path =
    editor.kind === 'batch'
      ? '/material-batches'
      : editor.kind === 'material'
        ? '/materials'
        : editor.kind === 'category'
          ? '/material-categories'
          : '/material-categories/attributes'
  const save = (data: FormData) => {
    if (category && assignment)
      return mutation(access, path + '/' + category.id + '/attributes', 'PUT', {
        attributeId: value(data, 'attributeId'),
        isRequired: data.has('isRequired'),
        isHardConstraint: data.has('isHardConstraint'),
      })
    if (existing && data.get('operation') === 'delete')
      return mutation(access, path + '/' + existing.id, 'DELETE')
    let body: Record<string, unknown>
    if (editor.kind === 'batch') {
      body = {
        batchCode: value(data, 'code'),
        manufacturedAt: value(data, 'manufacturedAt') || null,
        receivedAt:
          batch && value(data, 'receivedAt') === displayDate(batch.receivedAt)
            ? undefined
            : value(data, 'receivedAt') || null,
        expiresAt: value(data, 'expiresAt') || null,
        ...(batch
          ? { isActive: data.has('isActive') }
          : {
              companyId,
              materialId: value(data, 'materialId'),
              supplierId: value(data, 'supplierId') || undefined,
            }),
      }
    } else if (editor.kind === 'attribute') {
      body = {
        code: value(data, 'code'),
        name: value(data, 'name'),
        dataType: attributeType,
        unit: value(data, 'unit'),
        enumOptions:
          attributeType === 'ENUM'
            ? value(data, 'enumOptions')
                .split('\n')
                .map((s) => s.trim())
                .filter(Boolean)
            : undefined,
      }
    } else {
      body = {
        name: value(data, 'name'),
        description: value(data, 'description'),
        ...(existing
          ? { isActive: data.has('isActive') }
          : { code: value(data, 'code') }),
      }
      if (editor.kind === 'material') {
        if (!material)
          Object.assign(body, { categoryId, baseUnit: value(data, 'unit') })
        body.specifications = Object.fromEntries(
          categoryAttributes.flatMap(({ attribute: attr }) => {
            const entered = value(data, attr.id)
            if (!entered) return []
            return [
              [
                attr.id,
                attr.dataType === 'NUMBER'
                  ? Number(entered)
                  : attr.dataType === 'BOOLEAN'
                    ? entered === 'true'
                    : entered,
              ],
            ]
          }),
        )
      }
    }
    return mutation(
      access,
      existing ? path + '/' + existing.id : path,
      existing ? 'PATCH' : 'POST',
      body,
    )
  }
  return (
    <Dialog
      title={`${existing ? 'Edit' : 'New'} ${editor.kind}`}
      close={close}
      busy={form.busy}
    >
      {category && (
        <div className="inv-actions">
          <button
            type="button"
            aria-pressed={!assignment}
            onClick={() => setAssignment(false)}
          >
            Category details
          </button>
          <button
            type="button"
            aria-pressed={assignment}
            onClick={() => setAssignment(true)}
          >
            Assign an attribute
          </button>
        </div>
      )}
      <form
        key={String(assignment)}
        onSubmit={(event) => {
          const submitter = (event.nativeEvent as SubmitEvent)
            .submitter as HTMLButtonElement | null
          if (submitter?.value === 'delete') {
            event.preventDefault()
            if (window.confirm('Delete this unused catalog entry?'))
              void form.submit(
                event,
                () => mutation(access, path + '/' + existing?.id, 'DELETE'),
                'Catalog entry deleted.',
              )
          } else void form.submit(event, save, 'Catalog changes saved.')
        }}
      >
        <fieldset disabled={form.busy} className="inv-grid-form">
          {category && assignment ? (
            <>
              <label>
                Attribute
                <select name="attributeId" defaultValue="" required>
                  <option value="" disabled>
                    Choose an attribute
                  </option>
                  {definitions?.data?.map((definition) => (
                    <option key={definition.id} value={definition.id}>
                      {definition.name} · {definition.dataType}
                    </option>
                  ))}
                </select>
              </label>
              <label className="inv-check">
                <input type="checkbox" name="isRequired" /> Required
              </label>
              <label className="inv-check">
                <input type="checkbox" name="isHardConstraint" /> Hard
                constraint
              </label>
            </>
          ) : (
            <>
              {editor.kind !== 'batch' && (
                <label>
                  Name
                  <input
                    name="name"
                    required
                    maxLength={editor.kind === 'material' ? 200 : 150}
                    defaultValue={material?.name ?? category?.name}
                  />
                </label>
              )}
              {(!existing || batch) && (
                <label>
                  {editor.kind === 'batch' ? 'Batch code' : 'Code'}
                  <input
                    name="code"
                    required
                    maxLength={editor.kind === 'category' ? 50 : 100}
                    defaultValue={batch?.batchCode}
                  />
                </label>
              )}
              {editor.kind === 'material' && !material && (
                <>
                  <label>
                    Category
                    <select
                      required
                      value={categoryId}
                      onChange={(event) => setCategoryId(event.target.value)}
                    >
                      <option value="" disabled>
                        Choose a category
                      </option>
                      {categories
                        .filter((r) => r.isActive)
                        .map((r) => (
                          <option value={r.id} key={r.id}>
                            {r.name}
                          </option>
                        ))}
                    </select>
                  </label>
                  <label>
                    Measurement unit
                    <input
                      required
                      name="unit"
                      maxLength={30}
                      placeholder="e.g. kg, m, pcs"
                    />
                  </label>
                </>
              )}
              {editor.kind === 'material' &&
                categoryAttributes.map(({ attribute, isRequired }) => {
                  const current = material?.materialAttributeValues?.find(
                    ({ attributeId }) => attributeId === attribute.id,
                  )?.value
                  const options =
                    attribute.dataType === 'BOOLEAN'
                      ? [
                          ['true', 'Yes'],
                          ['false', 'No'],
                        ]
                      : attribute.enumOptions.map((r) => [r, r])
                  return (
                    <label key={attribute.id}>
                      {attribute.name}
                      {attribute.unit ? ` (${attribute.unit})` : ''}
                      {isRequired ? ' *' : ''}
                      {options.length ? (
                        <select
                          name={attribute.id}
                          required={isRequired}
                          defaultValue={
                            current === undefined ? '' : String(current)
                          }
                        >
                          <option value="">Select a value</option>
                          {options.map(([val, label]) => (
                            <option key={val} value={val}>
                              {label}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <input
                          name={attribute.id}
                          type={
                            attribute.dataType === 'NUMBER' ? 'number' : 'text'
                          }
                          step="any"
                          required={isRequired}
                          defaultValue={
                            current === undefined ? '' : String(current)
                          }
                        />
                      )}
                    </label>
                  )
                })}
              {(editor.kind === 'material' || editor.kind === 'category') && (
                <label className="inv-wide">
                  Description
                  <textarea
                    name="description"
                    maxLength={4000}
                    defaultValue={
                      material?.description ?? category?.description
                    }
                  />
                </label>
              )}
              {editor.kind === 'attribute' && (
                <>
                  <label>
                    Data type
                    <select
                      value={attributeType}
                      onChange={(event) => setAttributeType(event.target.value)}
                    >
                      {['STRING', 'NUMBER', 'BOOLEAN', 'ENUM'].map((type) => (
                        <option key={type} value={type}>
                          {type}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Unit
                    <input name="unit" maxLength={30} />
                  </label>
                  {attributeType === 'ENUM' && (
                    <label>
                      Allowed options (one per line)
                      <textarea name="enumOptions" required />
                    </label>
                  )}
                </>
              )}
              {editor.kind === 'batch' && (
                <>
                  {!batch && (
                    <>
                      <label>
                        Material
                        <select name="materialId" required defaultValue="">
                          <option value="" disabled>
                            Choose a material
                          </option>
                          {materials
                            .filter((r) => r.isActive && r.category.isActive)
                            .map((r) => (
                              <option key={r.id} value={r.id}>
                                {r.name} · {r.code}
                              </option>
                            ))}
                        </select>
                      </label>
                      <Choices
                        name="supplierId"
                        label="Supplier reference"
                        values={[
                          ['', 'No supplier'],
                          ...(suppliers?.data ?? []).map(
                            (s): [string, string] => [s.id, s.name],
                          ),
                        ]}
                      />
                    </>
                  )}
                  {batch?.supplier && <p>Supplier · {batch.supplier.name}</p>}
                  <label>
                    Manufactured
                    <input
                      name="manufacturedAt"
                      type="date"
                      defaultValue={batch?.manufacturedAt?.slice(0, 10)}
                    />
                  </label>
                  <label>
                    Received
                    <input
                      name="receivedAt"
                      type="date"
                      defaultValue={batch?.receivedAt?.slice(0, 10)}
                    />
                  </label>
                  <label>
                    Expires (UTC)
                    <input
                      name="expiresAt"
                      type="date"
                      defaultValue={batch?.expiresAt?.slice(0, 10)}
                    />
                  </label>
                </>
              )}
              {existing && (
                <label className="inv-check">
                  <input
                    name="isActive"
                    type="checkbox"
                    defaultChecked={existing.isActive}
                  />{' '}
                  Active
                </label>
              )}
            </>
          )}
          <div className="inv-form-action">
            <button className="pm-primary">
              {form.busy ? 'Saving…' : 'Save'}
            </button>
            {!assignment && (material || category) && (
              <button type="submit" value="delete" formNoValidate>
                Delete unused entry
              </button>
            )}
          </div>
        </fieldset>
        <Failure error={form.error ?? definitions?.error ?? suppliers?.error} />
      </form>
    </Dialog>
  )
}
