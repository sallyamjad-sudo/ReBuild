import type { Attribute, Batch, Category, Material } from './inventory-api'

type NamedOption = { id: string; name: string }
type CategoryStatus = Pick<Category, 'id' | 'name' | 'code' | 'isActive'>
type JsonRecord = Record<string, unknown>

function record(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function named(value: unknown): value is NamedOption & JsonRecord {
  return (
    record(value) &&
    typeof value.id === 'string' &&
    typeof value.name === 'string'
  )
}

function categoryStatus(value: unknown): value is CategoryStatus & JsonRecord {
  return (
    named(value) &&
    typeof value.code === 'string' &&
    typeof value.isActive === 'boolean'
  )
}

function attribute(value: unknown): value is Attribute {
  return (
    named(value) &&
    ['STRING', 'NUMBER', 'BOOLEAN', 'ENUM'].some(
      (type) => type === value.dataType,
    ) &&
    typeof value.code === 'string' &&
    Array.isArray(value.enumOptions) &&
    value.enumOptions.every((item) => typeof item === 'string')
  )
}

function category(value: unknown): value is Category {
  return (
    categoryStatus(value) &&
    Array.isArray(value.categoryAttributes) &&
    value.categoryAttributes.every(
      (item) =>
        record(item) &&
        typeof item.attributeId === 'string' &&
        typeof item.isRequired === 'boolean' &&
        typeof item.isHardConstraint === 'boolean' &&
        attribute(item.attribute),
    )
  )
}

function materialSummary(value: unknown): value is Batch['material'] {
  return (
    named(value) &&
    typeof value.code === 'string' &&
    typeof value.isActive === 'boolean' &&
    typeof value.baseUnit === 'string' &&
    categoryStatus(value.category)
  )
}

function material(value: unknown): value is Material {
  return (
    materialSummary(value) &&
    category(value.category) &&
    (!('materialAttributeValues' in value) ||
      (Array.isArray(value.materialAttributeValues) &&
        value.materialAttributeValues.every(
          (item) =>
            record(item) &&
            typeof item.attributeId === 'string' &&
            'value' in item,
        )))
  )
}

function batch(value: unknown): value is Batch {
  return (
    record(value) &&
    typeof value.id === 'string' &&
    typeof value.batchCode === 'string' &&
    typeof value.materialId === 'string' &&
    typeof value.isActive === 'boolean' &&
    materialSummary(value.material) &&
    (value.supplier == null || named(value.supplier)) &&
    [value.expiresAt, value.receivedAt, value.manufacturedAt].every(
      (date) => date == null || typeof date === 'string',
    )
  )
}

function list<T>(resource: string, matches: (item: unknown) => item is T) {
  return (payload: unknown): T[] => {
    if (!Array.isArray(payload) || !payload.every(matches))
      throw new Error(
        `The API returned incomplete ${resource} information. Reload and try again.`,
      )
    return payload
  }
}

export const decodeBatches = list('batch', batch)
export const decodeMaterials = list('material', material)
export const decodeCategories = list('category', category)
export const decodeAttributes = list('attribute', attribute)
export const decodeSuppliers = list('supplier', named)

export function activeBatches(batches: Batch[]) {
  return batches.filter(
    (batch) =>
      batch.isActive &&
      batch.material.isActive &&
      batch.material.category.isActive,
  )
}
