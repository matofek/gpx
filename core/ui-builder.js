/* ==========================================================================
 * ŠTRBINA // GPX v2 — Automatický generátor UI ovládacích prvkov zo schémy
 * ========================================================================== */

export function buildSchemaControls(container, schema, valuesObj, callbacks = {}) {
  container.innerHTML = '';
  if (!Array.isArray(schema) || schema.length === 0) return;
  const { onInput, onChange } = callbacks;

  for (const field of schema) {
    const val = valuesObj[field.key] !== undefined ? valuesObj[field.key] : field.default;
    const group = document.createElement('div');
    group.className = 'control-group';

    if (field.type === 'range') {
      const row = document.createElement('div'); row.className = 'control-row';
      const lbl = document.createElement('label'); lbl.className = 'control-label'; lbl.textContent = field.label;
      const valEl = document.createElement('span'); valEl.className = 'control-val';
      const unit = field.unit || '';
      valEl.textContent = `${val}${unit}`;
      row.append(lbl, valEl);

      const input = document.createElement('input');
      input.type = 'range';
      input.min = String(field.min ?? 0); input.max = String(field.max ?? 100);
      input.step = String(field.step ?? 1); input.value = String(val);
      input.addEventListener('input', () => {
        const num = Number(input.value);
        valEl.textContent = `${num}${unit}`;
        valuesObj[field.key] = num;
        if (onInput) onInput(field.key, num);
      });
      input.addEventListener('change', () => {
        const num = Number(input.value);
        valuesObj[field.key] = num;
        if (onChange) onChange(field.key, num);
      });
      group.append(row, input);
    } else if (field.type === 'select') {
      const lbl = document.createElement('label');
      lbl.className = 'control-label'; lbl.style.display = 'block'; lbl.style.marginBottom = '5px';
      lbl.textContent = field.label;
      const select = document.createElement('select');
      for (const opt of field.options || []) {
        const o = document.createElement('option');
        o.value = opt.value; o.textContent = opt.label;
        if (opt.value === val) o.selected = true;
        select.appendChild(o);
      }
      select.addEventListener('change', () => {
        valuesObj[field.key] = select.value;
        if (onChange) onChange(field.key, select.value);
      });
      group.append(lbl, select);
    } else if (field.type === 'checkbox') {
      const lbl = document.createElement('label'); lbl.className = 'check-row';
      const cb = document.createElement('input'); cb.type = 'checkbox'; cb.checked = !!val;
      cb.addEventListener('change', () => {
        valuesObj[field.key] = cb.checked;
        if (onChange) onChange(field.key, cb.checked);
      });
      lbl.append(cb, document.createTextNode(field.label));
      group.appendChild(lbl);
    } else if (field.type === 'color') {
      const row = document.createElement('div'); row.className = 'control-row';
      const lbl = document.createElement('label'); lbl.className = 'control-label'; lbl.textContent = field.label;
      const input = document.createElement('input');
      input.type = 'color'; input.value = String(val || '#18181b');
      input.style.cssText = 'width:44px;height:24px;border:1px solid var(--border-strong);border-radius:4px;background:transparent;cursor:pointer;';
      input.addEventListener('input', () => { valuesObj[field.key] = input.value; if (onInput) onInput(field.key, input.value); });
      input.addEventListener('change', () => { valuesObj[field.key] = input.value; if (onChange) onChange(field.key, input.value); });
      row.append(lbl, input);
      group.appendChild(row);
    }
    container.appendChild(group);
  }
}
