import { useState, type FormEvent } from 'react'
import type { Attribute, Material } from '../Inventory/inventory-api'
import type { Access } from '../Projects/project-hooks'
import { useMutation } from '../Projects/project-hooks'
import { displayError, type Item, type Requirements, type Rule } from './matching-model'

const operators: Record<Attribute['dataType'], Rule['operator'][]> = {
  NUMBER: ['eq', 'min', 'max', 'range'], STRING: ['eq'], BOOLEAN: ['eq'], ENUM: ['eq', 'in'],
}
const labels = { eq: 'Equals', min: 'At least', max: 'At most', range: 'Between (inclusive)', in: 'Any of' }

function RequirementField({ attribute, hard, baseline, rule, onChange }: {
  attribute: Attribute; hard: boolean; baseline: unknown; rule?: Rule; onChange: (rule?: Rule) => void
}) {
  const type = attribute.dataType
  const defaultValue = type === 'NUMBER' ? 0 : type === 'BOOLEAN' ? false : type === 'ENUM' ? attribute.enumOptions[0] : ''
  const unit = type === 'NUMBER' && attribute.unit ? attribute.unit : undefined
  return <fieldset className="mm-requirement">
    <legend>{attribute.name}{attribute.unit ? ` (${attribute.unit})` : ''}</legend>
    {hard ? <p>Mandatory catalog specification · {baseline == null ? 'Missing' : String(baseline)}</p> : null}
    <label>Condition
      <select value={rule?.operator ?? ''} onChange={event => {
        const operator = event.target.value as Rule['operator'] | ''
        onChange(!operator ? undefined : {
          attributeId: attribute.id, operator, unit,
          ...(operator === 'range' ? { min: 0, max: 0 } : operator === 'in' ? { values: [] } : { value: defaultValue }),
        })
      }}>
        <option value="">{hard ? 'Use catalog specification' : 'No preference'}</option>
        {operators[type].map(key => <option value={key} key={key}>{labels[key]}</option>)}
      </select>
    </label>
    {rule?.operator === 'range' ? <div className="mm-columns">
      <label>Minimum<input type="number" required step="any" value={Number.isFinite(rule.min) ? rule.min : ''} onChange={event => onChange({ ...rule, min: event.target.valueAsNumber })} /></label>
      <label>Maximum<input type="number" required step="any" value={Number.isFinite(rule.max) ? rule.max : ''} onChange={event => onChange({ ...rule, max: event.target.valueAsNumber })} /></label>
    </div> : rule?.operator === 'in' ? <label>Allowed options
      <select multiple required value={rule.values} onChange={event => onChange({ ...rule, values: Array.from(event.target.selectedOptions, option => option.value) })}>
        {attribute.enumOptions.map(option => <option key={option}>{option}</option>)}
      </select>
    </label> : rule && (type === 'BOOLEAN' || type === 'ENUM') ? <label>Value
      <select value={String(rule.value ?? '')} onChange={event => onChange({ ...rule, value: type === 'BOOLEAN' ? event.target.value === 'true' : event.target.value })}>
        {(type === 'BOOLEAN' ? ['false', 'true'] : attribute.enumOptions).map(option => <option key={option}>{option}</option>)}
      </select>
    </label> : rule ? <label>Value<input type={type === 'NUMBER' ? 'number' : 'text'} required step={type === 'NUMBER' ? 'any' : undefined}
      value={typeof rule.value === 'number' && !Number.isFinite(rule.value) ? '' : String(rule.value ?? '')}
      onChange={event => onChange({ ...rule, value: type === 'NUMBER' ? event.target.valueAsNumber : event.target.value })} /></label> : null}
  </fieldset>
}

export default function ItemEditor({ access, path, item, materials, saved, cancel }: {
  access: Access; path: string; item?: Item; materials: Material[]; saved: () => void; cancel: () => void
}) {
  const mutation = useMutation(access)
  const [materialId, setMaterialId] = useState(item?.materialId ?? '')
  const [quantity, setQuantity] = useState(item?.requestedQuantity ?? '')
  const [singleBatchOnly, setBatch] = useState(item?.singleBatchOnly ?? false)
  const [allowAlternatives, setAlternatives] = useState(item?.technicalRequirements?.allowAlternatives ?? false)
  const [description, setDescription] = useState(item?.technicalRequirements?.description ?? '')
  const [rules, setRules] = useState<Rule[]>(item?.technicalRequirements?.attributes ?? [])
  const material = materials.find(entry => entry.id === materialId)
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!material) return
    const technicalRequirements: Requirements | null = rules.length || allowAlternatives || description.trim()
      ? { version: 1, attributes: rules, allowAlternatives, description: description.trim() || undefined } : null
    void mutation.submit(item ? `${path}/${item.id}` : path, item ? 'PATCH' : 'POST', {
      ...(item ? {} : { materialId }), unit: material.baseUnit, requestedQuantity: quantity, singleBatchOnly, technicalRequirements,
    }, saved)
  }
  return <form className="mm-form" onSubmit={submit}>
    <div className="mm-columns">
      <label>Catalog material<select required disabled={!!item} value={materialId}
        onChange={event => { setMaterialId(event.target.value); setRules([]) }}>
        <option value="">Select material</option>
        {materials.map(entry => <option value={entry.id} key={entry.id}>{entry.name} · {entry.code}</option>)}
      </select></label>
      <label>{material ? `Requested quantity (${material.baseUnit})` : 'Requested quantity'}
        <input inputMode="decimal" required pattern="[0-9]{1,15}(\.[0-9]{1,3})?" value={quantity} onChange={event => setQuantity(event.target.value)} />
      </label>
    </div>
    <label className="mm-check"><input type="checkbox" checked={singleBatchOnly} onChange={event => setBatch(event.target.checked)} />Use one batch</label>
    <label className="mm-check"><input type="checkbox" checked={allowAlternatives} onChange={event => setAlternatives(event.target.checked)} />Discover advisory alternatives</label>
    {allowAlternatives && <p>Company substitution rules identify permitted pairs. Reservations require the exact material.</p>}
    <label>Matching description or terminology<textarea dir="auto" value={description} maxLength={500} onChange={event => setDescription(event.target.value)} /></label>
    {!!material?.category.categoryAttributes.length && <div className="mm-columns">
      {material.category.categoryAttributes.map(({ attribute, isHardConstraint }) => <RequirementField
        key={attribute.id} attribute={attribute} hard={isHardConstraint}
        baseline={material.materialAttributeValues?.find(value => value.attributeId === attribute.id)?.value}
        rule={rules.find(entry => entry.attributeId === attribute.id)}
        onChange={next => setRules(previous => [...previous.filter(entry => entry.attributeId !== attribute.id), ...(next ? [next] : [])])} />)}
    </div>}
    {mutation.error != null && <p role="alert">{displayError(mutation.error)}</p>}
    <div className="mm-actions"><button disabled={mutation.busy || !material} type="submit">Save item</button>
      <button disabled={mutation.busy} type="button" onClick={cancel}>Cancel</button></div>
  </form>
}
