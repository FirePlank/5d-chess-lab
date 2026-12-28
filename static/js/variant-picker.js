import { el } from './util.js';
import { ROUTE } from './nav.js';

const DESCRIPTIONS = {
  Standard: '8×8, the main game',
  Simple: 'Smaller sets, 6×6 and 7×7',
  Small: '5×5',
  'Very Small': '4×4',
  Misc: 'Several timelines, odd sets',
  Focused: 'One kind of piece',
  'Checkmate Practice': 'Mate with a lone piece',
};

function chevron(points, className) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', className);
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.innerHTML = `<polyline points="${points}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>`;
  return svg;
}

/** The grouped variant picker shared by Analysis and Play; each owns its selection. */
export class VariantPicker {
  constructor(root, { variants, value = null, onChange, flat = false }) {
    this.root = root;
    this.variants = variants;
    this.onChange = onChange;
    this.flat = flat;
    this.groups = [];
    for (const variant of variants) {
      const [name, ...rest] = variant.name.split(' - ');
      let group = this.groups.find((g) => g.name === name);
      // A group's description: the variant's own (`desc`: a rule variant's own start), else the site's.
      if (!group) this.groups.push((group = { name, variants: [], desc: variant.desc || DESCRIPTIONS[name] || '' }));
      group.variants.push({ name: variant.name, label: variant.label || rest.join(' - ') || name });
    }
    this.label = el('span', { class: 'variant-name' });
    this.button = el('button', { type: 'button', class: 'variant-display', 'aria-label': 'Variant', 'aria-haspopup': 'menu', 'aria-expanded': 'false' },
      this.label, chevron('6 9 12 15 18 9', 'selector-arrow'));
    this.menu = el('div', { class: 'variant-dropdown', role: 'menu', 'aria-label': 'Variants' });
    root.replaceChildren(this.button, this.menu);
    this.menu.addEventListener('click', (event) => event.stopPropagation());
    this.setValue(value);
    this.button.onclick = () => {
      if (this.menu.classList.contains('open')) return this.close();
      this.showGroups();
      this.menu.classList.add('open');
      this.button.classList.add('open');
      this.button.setAttribute('aria-expanded', 'true');
    };
    document.addEventListener('click', (event) => { if (!root.contains(event.target)) this.close(); });
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && this.menu.classList.contains('open')) {
        this.close();
        this.button.focus();
      }
    });
    window.addEventListener(ROUTE, () => this.close());
  }

  setValue(value) {
    this.value = value;
    // The closed picker shows the short name ("Turn Zero", not "Standard - Turn Zero") so it fits.
    const v = this.variants.find((x) => x.name === value);
    this.label.textContent = this.custom?.value === value ? this.custom.label
      : v ? (this.title(v)) : 'Custom position';
    if (v) this.button.title = v.name;
    this.close();
  }

  /** A variant's short name: its own label, or its name without the group. */
  title(variant) {
    if (variant.label) return variant.label;
    if (this.flat) return variant.name;
    const [name, ...rest] = variant.name.split(' - ');
    return rest.join(' - ') || name;
  }

  setCustom(value, label) {
    this.custom = { value, label };
    this.setValue(value);
  }

  close() {
    this.menu.classList.remove('open');
    this.button.classList.remove('open');
    this.button.setAttribute('aria-expanded', 'false');
  }

  choose(name) {
    this.setValue(name);
    this.onChange(name);
  }

  showGroups() {
    if (this.flat) {
      this.menu.replaceChildren(...this.variants.map(variant => el('button', {
        type: 'button', class: 'variant-item' + (variant.name === this.value ? ' on' : ''),
        role: 'menuitem', onclick: () => this.choose(variant.name),
      }, el('span', { class: 'variant-item-name', text: this.title(variant) }),
      variant.blurb ? el('span', { class: 'group-desc', text: variant.blurb }) : null)));
      this.menu.scrollTop = 0;
      return;
    }
    const custom = this.custom ? el('button', {
      type: 'button', class: 'variant-item' + (this.value === this.custom.value ? ' on' : ''), role: 'menuitem',
      text: this.custom.label, onclick: () => this.choose(this.custom.value),
    }) : null;
    this.menu.replaceChildren(...[custom, ...this.groups.map((group) => el('button', {
      type: 'button', class: 'variant-group-item' + (group.variants.some((v) => v.name === this.value) ? ' on' : ''), role: 'menuitem',
      onclick: () => this.showGroup(group),
    }, el('span', { class: 'group-name', text: group.name }), el('span', { class: 'group-desc', text: group.desc }),
    chevron('9 6 15 12 9 18', 'group-arrow')))].filter(Boolean));
    this.menu.scrollTop = 0;
  }

  showGroup(group) {
    this.menu.replaceChildren(
      el('button', { type: 'button', class: 'variant-list-back', onclick: () => this.showGroups() },
        chevron('15 18 9 12 15 6', 'back-arrow'), el('span', { class: 'group-name', text: group.name }),
        el('span', { class: 'group-desc', text: group.desc })),
      ...group.variants.map((variant) => el('button', {
        type: 'button', class: 'variant-item' + (variant.name === this.value ? ' on' : ''), role: 'menuitem', title: variant.name,
        text: variant.label, onclick: () => this.choose(variant.name),
      })));
    this.menu.scrollTop = 0;
  }
}
