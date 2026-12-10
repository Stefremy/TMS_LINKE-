const test = require('node:test')
const assert = require('node:assert/strict')
const React = require('react')
const { renderToStaticMarkup } = require('react-dom/server')
const { createLoader } = require('./helpers/load-typescript.cjs')

const { ExtrasSelect } = createLoader({ react: React, 'react/jsx-runtime': require('react/jsx-runtime'), 'lucide-react': require('lucide-react'),
  '@radix-ui/react-popover': require('@radix-ui/react-popover') })('components/shipments/ExtrasSelect.tsx')
const options = [{ value: 'a', label: 'CL001 · Linke Distribuição' }, { value: 'b', label: 'CL002 · ZOOMITECH' }]
const render = props => renderToStaticMarkup(React.createElement(ExtrasSelect, { options, onChange() {}, label: 'Cliente', ...props }))

test('single searchable select shows the placeholder, then the chosen client, and can be disabled', () => {
  assert.match(render({ single: true, searchable: true, selected: [], placeholder: '-- Selecione o cliente --' }), /-- Selecione o cliente --/)
  const chosen = render({ single: true, searchable: true, selected: ['b'], placeholder: '-- Selecione o cliente --' })
  assert.match(chosen, /CL002 · ZOOMITECH/)
  assert.match(chosen, /aria-label="Cliente: CL002 · ZOOMITECH"/)
  assert.match(render({ single: true, selected: [], disabled: true }), /disabled=""/)
})

test('multi-select keeps its summary for filters', () => {
  assert.match(render({ selected: [] }), /Todos/)
  assert.match(render({ selected: ['a', 'b'] }), /2 selecionados/)
})
