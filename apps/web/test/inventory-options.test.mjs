import assert from 'node:assert/strict'
import test from 'node:test'
import {
  activeBatches,
  decodeAttributes,
  decodeBatches,
  decodeCategories,
  decodeMaterials,
  decodeSuppliers,
} from '../src/pages/Inventory/inventory-options.ts'

const category = { id: 'category', name: 'Cement', code: 'CEM', isActive: true }
const material = {
  id: 'material',
  name: 'Portland cement',
  code: 'P42',
  baseUnit: 'kg',
  isActive: true,
  category,
}
const batch = {
  id: 'batch',
  materialId: material.id,
  batchCode: 'RC-01',
  isActive: true,
  material,
  supplier: null,
}

test('stock registration offers only batches with active batch, material, and category', () => {
  const rows = [
    batch,
    { ...batch, id: 'inactive-batch', isActive: false },
    {
      ...batch,
      id: 'inactive-material',
      material: { ...material, isActive: false },
    },
    {
      ...batch,
      id: 'inactive-category',
      material: { ...material, category: { ...category, isActive: false } },
    },
  ]
  assert.deepEqual(activeBatches(decodeBatches(rows)), [batch])
  assert.deepEqual(activeBatches(decodeBatches(rows.slice(1))), [])
  assert.deepEqual(decodeBatches([]), [])
})

test('a successful response with the old batch shape becomes a lookup error', () => {
  const { category: _category, ...oldMaterial } = material
  assert.throws(
    () => decodeBatches([{ ...batch, material: oldMaterial }]),
    /incomplete batch information/,
  )
  assert.throws(
    () => decodeBatches([{ ...batch, material: null }]),
    /incomplete batch information/,
  )
  assert.throws(
    () => decodeBatches({ items: [batch] }),
    /incomplete batch information/,
  )
  assert.throws(
    () =>
      decodeBatches([
        {
          ...batch,
          material: {
            ...material,
            category: { ...category, isActive: 'true' },
          },
        },
      ]),
    /incomplete batch information/,
  )
})

test('other inventory form lookups validate the data their controls consume', () => {
  const attribute = {
    id: 'grade',
    name: 'Grade',
    code: 'GRADE',
    dataType: 'ENUM',
    enumOptions: ['42.5 N'],
  }
  const fullCategory = {
    ...category,
    categoryAttributes: [
      {
        attributeId: attribute.id,
        attribute,
        isRequired: true,
        isHardConstraint: false,
      },
    ],
  }
  const fullMaterial = {
    ...material,
    category: fullCategory,
    materialAttributeValues: [{ attributeId: attribute.id, value: '42.5 N' }],
  }
  assert.deepEqual(decodeMaterials([fullMaterial]), [fullMaterial])
  assert.deepEqual(decodeCategories([fullCategory]), [fullCategory])
  assert.deepEqual(decodeAttributes([attribute]), [attribute])
  assert.deepEqual(
    decodeSuppliers([{ id: 'supplier', name: 'Harbor Supply' }]),
    [{ id: 'supplier', name: 'Harbor Supply' }],
  )
  assert.throws(
    () => decodeMaterials([{ ...fullMaterial, category: undefined }]),
    /incomplete material information/,
  )
  assert.throws(
    () => decodeCategories([category]),
    /incomplete category information/,
  )
  assert.throws(
    () => decodeAttributes([{ ...attribute, enumOptions: null }]),
    /incomplete attribute information/,
  )
  assert.throws(
    () => decodeSuppliers([null]),
    /incomplete supplier information/,
  )
})
