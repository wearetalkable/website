/* dc-lite: runs the Talkable pages outside the design canvas.
   Supports {{holes}} in text and attributes, <sc-if>, <sc-for>, on* events,
   and a DCLogic component with props, state, setState, renderVals and lifecycle. */
(function () {
  'use strict';
  var HOLE = /\{\{\s*([^}]*?)\s*\}\}/g;
  var SINGLE = /^\s*\{\{\s*([^}]*?)\s*\}\}\s*$/;

  function lookup(path, ctx) {
    path = path.trim();
    if (path === 'true') return true;
    if (path === 'false') return false;
    if (path === 'null') return null;
    if (/^-?\d+(\.\d+)?$/.test(path)) return parseFloat(path);
    var parts = path.split('.');
    var cur;
    var found = false;
    for (var i = ctx.locals.length - 1; i >= 0; i--) {
      if (Object.prototype.hasOwnProperty.call(ctx.locals[i], parts[0])) {
        cur = ctx.locals[i][parts[0]];
        found = true;
        break;
      }
    }
    if (!found) cur = ctx.vals ? ctx.vals[parts[0]] : undefined;
    for (var j = 1; j < parts.length && cur != null; j++) cur = cur[parts[j]];
    return cur;
  }

  function interp(str, ctx) {
    var m = str.match(SINGLE);
    if (m) return lookup(m[1], ctx);
    return str.replace(HOLE, function (_, p) {
      var v = lookup(p, ctx);
      return v == null ? '' : String(v);
    });
  }

  function withLocal(ctx, name, item) {
    var o = {};
    o[name] = item;
    return { vals: ctx.vals, locals: ctx.locals.concat([o]) };
  }

  function mount(kids, ctx) {
    var start = document.createComment('');
    var end = document.createComment('');
    var nodes = [start];
    var ups = [];
    for (var i = 0; i < kids.length; i++) buildNode(kids[i], ctx, nodes, ups);
    nodes.push(end);
    return {
      start: start,
      end: end,
      nodes: nodes,
      update: function (c) { for (var k = 0; k < ups.length; k++) ups[k](c); },
      remove: function () {
        var x = start;
        while (x) {
          var nx = x.nextSibling;
          var last = x === end;
          if (x.parentNode) x.parentNode.removeChild(x);
          if (last) break;
          x = nx;
        }
      }
    };
  }

  function insertAfter(ref, nodes) {
    var parent = ref.parentNode;
    if (!parent) return;
    var next = ref.nextSibling;
    for (var i = 0; i < nodes.length; i++) parent.insertBefore(nodes[i], next);
  }

  function eventName(attr, tag) {
    var n = attr.slice(2).toLowerCase();
    if (n === 'change' && (tag === 'input' || tag === 'textarea')) return 'input';
    if (n === 'doubleclick') return 'dblclick';
    return n;
  }

  function buildNode(n, ctx, out, ups) {
    if (n.nodeType === 3) {
      var src = n.data;
      var t = document.createTextNode(src);
      if (src.indexOf('{{') >= 0) {
        var ut = function (c) {
          var v = src.replace(HOLE, function (_, p) { var x = lookup(p, c); return x == null ? '' : String(x); });
          if (t.data !== v) t.data = v;
        };
        ut(ctx);
        ups.push(ut);
      }
      out.push(t);
      return;
    }
    if (n.nodeType !== 1) return;
    var tag = n.localName;

    if (tag === 'sc-if') {
      var expr = n.getAttribute('value') || '';
      var ikids = Array.prototype.slice.call(n.childNodes);
      var anchor = document.createComment('if');
      var inst = null;
      out.push(anchor);
      if (interp(expr, ctx)) {
        inst = mount(ikids, ctx);
        for (var a = 0; a < inst.nodes.length; a++) out.push(inst.nodes[a]);
      }
      ups.push(function (c) {
        var on = !!interp(expr, c);
        if (on && !inst) { inst = mount(ikids, c); insertAfter(anchor, inst.nodes); }
        else if (on && inst) inst.update(c);
        else if (!on && inst) { inst.remove(); inst = null; }
      });
      return;
    }

    if (tag === 'sc-for') {
      var lexpr = n.getAttribute('list') || '';
      var as = n.getAttribute('as') || 'item';
      var fkids = Array.prototype.slice.call(n.childNodes);
      var fanchor = document.createComment('for');
      var items = [];
      out.push(fanchor);
      var list0 = interp(lexpr, ctx) || [];
      for (var f = 0; f < list0.length; f++) {
        var it = mount(fkids, withLocal(ctx, as, list0[f]));
        items.push(it);
        for (var b = 0; b < it.nodes.length; b++) out.push(it.nodes[b]);
      }
      ups.push(function (c) {
        var list = interp(lexpr, c) || [];
        var i;
        for (i = 0; i < Math.min(list.length, items.length); i++) items[i].update(withLocal(c, as, list[i]));
        for (i = items.length; i < list.length; i++) {
          var ni = mount(fkids, withLocal(c, as, list[i]));
          insertAfter(items.length ? items[items.length - 1].end : fanchor, ni.nodes);
          items.push(ni);
        }
        while (items.length > list.length) items.pop().remove();
      });
      return;
    }

    var el = n.cloneNode(false);
    var attrs = Array.prototype.slice.call(n.attributes);
    attrs.forEach(function (at) {
      var name = at.name;
      var value = at.value;
      if (name.indexOf('hint-') === 0) { el.removeAttribute(name); return; }
      if (value.indexOf('{{') < 0) return;
      if (/^on[a-z]/i.test(name) && name.length > 2) {
        el.removeAttribute(name);
        var handler = null;
        var uh = function (c) { handler = interp(value, c); };
        uh(ctx);
        ups.push(uh);
        el.addEventListener(eventName(name, tag), function (e) {
          if (typeof handler === 'function') handler(e);
        });
        return;
      }
      var isProp = name === 'value' && (tag === 'input' || tag === 'textarea' || tag === 'select');
      var last = {};
      /* Compare with what we last rendered, not the live attribute, so values the page's own
         script sets (CSS variables for the cursor effects) survive re-renders. */
      var ua = function (c) {
        var v = interp(value, c);
        if (isProp) {
          var sv = v == null ? '' : String(v);
          if (el.value !== sv) el.value = sv;
          return;
        }
        var s = v === false || v == null ? null : String(v);
        if (s === last.v) return;
        last.v = s;
        if (s === null) { el.removeAttribute(name); return; }
        if (name === 'style') {
          var keep = {};
          for (var q = 0; q < el.style.length; q++) {
            var pr = el.style[q];
            if (pr.indexOf('--') === 0 && s.indexOf(pr + ':') < 0) keep[pr] = el.style.getPropertyValue(pr);
          }
          el.setAttribute('style', s);
          for (var kp in keep) el.style.setProperty(kp, keep[kp]);
          return;
        }
        el.setAttribute(name, s);
      };
      ua(ctx);
      ups.push(ua);
    });
    var kids = [];
    var src2 = n.localName === 'template' ? n.content.childNodes : n.childNodes;
    for (var k = 0; k < src2.length; k++) buildNode(src2[k], ctx, kids, ups);
    for (var q = 0; q < kids.length; q++) el.appendChild(kids[q]);
    out.push(el);
  }

  function DCLogic(props) {
    this.props = props || {};
    this.state = {};
  }
  DCLogic.prototype.setState = function (o) {
    if (typeof o === 'function') o = o(this.state);
    this.state = Object.assign({}, this.state, o);
    if (this.__schedule) this.__schedule();
  };
  DCLogic.prototype.renderVals = function () { return {}; };
  window.DCLogic = DCLogic;

  window.dcBoot = function (Component, props) {
    var tpl = document.getElementById('dc-tpl');
    var host = document.getElementById('dc-root');
    var comp = new Component(props || {});
    var inst = mount(Array.prototype.slice.call(tpl.content.childNodes), { vals: comp.renderVals(), locals: [] });
    for (var i = 0; i < inst.nodes.length; i++) host.appendChild(inst.nodes[i]);
    var pending = false;
    comp.__schedule = function () {
      if (pending) return;
      pending = true;
      Promise.resolve().then(function () {
        pending = false;
        inst.update({ vals: comp.renderVals(), locals: [] });
      });
    };
    if (typeof comp.componentDidMount === 'function') comp.componentDidMount();
    window.addEventListener('pagehide', function () {
      if (typeof comp.componentWillUnmount === 'function') comp.componentWillUnmount();
    });
  };
})();
