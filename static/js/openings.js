import { Rules } from './kairos.js';
import { OpeningTree, openingUrl, bookVariants } from './opening-tree.js';
import { VariantPicker } from './variant-picker.js';
import { $, el } from './util.js';
import { preview } from './mini-boards.js';
import { positionFromView, continueFrom } from './position.js';
import { goTo } from './nav.js';
import { START_POSITIONS } from './start-positions.js';

export { preview };

export class Openings {
  constructor(app) { this.app = app; }
  async activate(params) {
    const request = this.request = (this.request || 0) + 1;
    $('#opening-error').textContent = '';
    try {
      if (!this.ready) this.ready = Rules.create().then(rules => { this.tree = new OpeningTree(rules); });
      await this.ready;
      if (request !== this.request || this.app.route !== 'openings') return;
      const variants = this.variants ||= bookVariants(this.tree.rules, START_POSITIONS);
      this.variant = params.get('variant') || 'Standard - Turn Zero';
      if (!variants.some(v => v.name === this.variant)) throw new Error('No opening book for this variant.');
      this.moves = JSON.parse(params.get('moves') || '[]');
      if (!Array.isArray(this.moves) || !this.moves.every(m => typeof m === 'string')) throw new Error('Invalid opening line.');
      if (!this.picker) this.picker = new VariantPicker($('#opening-variant'), { variants, flat: true,
        onChange: variant => { goTo(openingUrl(variant)); } });
      this.picker.setValue(this.variant);
      this.tree.load(this.variant, this.moves);
      this.render();
    } catch (e) {
      $('#opening-content').replaceChildren();
      $('#opening-error').replaceChildren(el('p', { text: e.message }), el('a', { href: './openings', text: 'Back to openings' }));
    }
  }
  deactivate() { this.request = (this.request || 0) + 1; this.picker?.close(); }
  render() {
    const tree = this.tree;
    const crumbs = el('nav', { class: 'opening-path', 'aria-label': 'Opening moves' },
      el('a', { href: openingUrl(this.variant), text: 'Starting position', 'aria-current': this.moves.length ? null : 'page' }));
    tree.path.slice(1).forEach((m, i) => crumbs.append(el('span', { class: 'path-separator', text: '›' }),
      el('a', { href: openingUrl(this.variant, this.moves.slice(0, i + 1)), text: m.pgn,
        'aria-current': i === this.moves.length - 1 ? 'page' : null })));
    const heading = el('div', { class: 'opening-heading' }, el('h1', { text: tree.opening?.name || (this.moves.length ? tree.path.at(-1).pgn : 'Chess openings') }));
    const uci = 'position ' + tree.start + (this.moves.length ? ' moves ' + this.moves.join(' submit ') + ' submit' : '');
    const actions = el('div', { class: 'opening-actions' },
      el('a', { class: 'btn', href: './analysis#uci=' + encodeURIComponent(uci), text: 'Analyse position' }),
      el('button', { type: 'button', class: 'btn', text: 'Play from here', onclick: () => continueFrom(this.app, positionFromView(tree.view)) }));
    const intro = this.moves.length ? el('div', { class: 'opening-intro' }, preview(tree.view), actions) : actions;
    const grid = el('div', { class: 'opening-nexts' });
    for (const move of tree.children) {
      const named = move.opening?.node === move.node ? move.opening.name : null;
      grid.append(el('a', { class: 'opening-next', href: openingUrl(this.variant, [...this.moves, move.lan]),
        'aria-label': `${move.pgn}${named ? ', ' + named : ''}, ${move.count} continuations` },
      el('div', { class: 'opening-next-title' }, el('strong', { text: named || move.pgn }),
        named ? el('span', { class: 'opening-next-move', text: move.pgn }) : null),
      preview(move.view), el('div', { class: 'opening-next-meta' },
        el('span', { text: move.count ? `${move.count} continuation${move.count === 1 ? '' : 's'}` : 'End of book line' }),
        el('span', { text: 'Explore →' }))));
    }
    const section = el('h2', { class: 'opening-next-heading', text: this.moves.length ? 'Continuations' : 'First moves' });
    $('#opening-content').replaceChildren(crumbs, heading, intro, section,
      tree.children.length ? grid : el('p', { class: 'opening-empty', text: 'No further moves in the opening book. Continue exploring this position on the analysis board.' }));
    $('#openings').scrollTop = 0;
  }
}
