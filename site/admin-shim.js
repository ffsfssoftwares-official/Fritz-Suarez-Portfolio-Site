// Connects the site's built-in editorial console to your own sign-in and GitHub storage.
// This file holds no secrets: every request is checked again on the server.
(function () {
"use strict";
var SITE = window.__SITE, API = "/admin/api";
var state = { docs: {} }, stateSha = "", assetsMade = {}, listeners = [], previewing = false, chain = Promise.resolve();
var TYPES = { jpg: "image/jpeg", png: "image/png", webp: "image/webp", gif: "image/gif", mp4: "video/mp4", pdf: "application/pdf" };
var note = function (t, kind) {
  var n = document.getElementById("cmsnote");
  if (!n) { n = document.createElement("div"); n.id = "cmsnote"; n.setAttribute("role", "status");
    n.style.cssText = "position:fixed;left:1rem;bottom:1rem;z-index:100000;max-width:26rem;background:#111;color:#fff;border:1px solid #777;border-radius:8px;padding:.6rem .9rem;font:14px system-ui";
    document.body.appendChild(n); }
  n.textContent = t; n.hidden = !t;
  n.style.borderColor = kind === "error" ? "#ff6b6b" : kind === "ok" ? "#51cf66" : "#777";
};
function b64(bytes) { var o = "", i; for (i = 0; i < bytes.length; i += 32768) o += String.fromCharCode.apply(null, bytes.subarray(i, i + 32768)); return btoa(o); }
var SIGNIN = "Could not reach the server. Check your connection. If your sign-in expired, open /admin in a new tab, sign in, then try again here.";
function reach(url, init) { return fetch(url, init).catch(function () { throw new Error(SIGNIN); }); }
function call(method, query, body, sha) {
  var headers = { "X-Console": "1" }; if (sha) headers["X-Sha"] = sha; if (body) headers["Content-Type"] = "text/plain";
  return reach(API + query, { method: method, headers: headers, body: body }).then(function (r) {
    return r.json().catch(function () { return {}; }).then(function (j) {
      if (!r.ok) throw new Error(j.error || "Request failed. If you were signed out, reload the page.");
      return j; }); });
}
var ready = reach(API + "?path=data/console.json").then(function (r) {
  if (r.status === 404) return null;
  if (!r.ok) throw new Error("Could not load your saved drafts. Reload the page.");
  stateSha = r.headers.get("X-Sha"); return r.json();
}).then(function (j) { if (j && j.docs) state = j; });
ready.catch(function (e) { note(e.message, "error"); });

// Saves run one after another so they never overwrite each other.
function queue(job) { var run = chain.then(job); chain = run.catch(function () {}); return run; }
function persist() {
  return queue(function () {
    note("Saving...");
    return call("PUT", "?path=data/console.json", b64(new TextEncoder().encode(JSON.stringify(state))), stateSha)
      .then(function (j) { stateSha = j.sha; note(""); }, function (e) { note("Not saved: " + e.message, "error"); throw e; });
  });
}
function snap(path) { var v = state.docs[path]; return { id: path.split("/").pop(), exists: v !== undefined, data: function () { return v === undefined ? undefined : JSON.parse(JSON.stringify(v)); } }; }
function collection(name) { return { docs: Object.keys(state.docs).filter(function (k) { return k.indexOf(name + "/") === 0; }).map(snap) }; }
function emit() { listeners.forEach(function (l) { try { l(); } catch (e) { console.error(e); } }); }
var db = {
  doc: function (path) {
    var write = function (v) { if (v === undefined) delete state.docs[path]; else state.docs[path] = JSON.parse(JSON.stringify(v)); emit(); return persist(); };
    return {
      get: function () { return ready.then(function () { return snap(path); }); },
      set: function (v) { return ready.then(function () { return write(v); }); },
      update: function (v) { return ready.then(function () { return write(Object.assign({}, state.docs[path], v)); }); },
      delete: function () { return ready.then(function () { return write(undefined); }); },
      onSnapshot: function (cb) { var fire = function () { cb(snap(path)); }; listeners.push(fire); ready.then(function () { setTimeout(fire, 0); }); }
    };
  },
  collection: function (name) { return { onSnapshot: function (cb) { var fire = function () { cb(collection(name)); }; listeners.push(fire); ready.then(function () { setTimeout(fire, 0); }); } }; }
};

// Large photos are resized before upload so the site stays fast.
function shrink(file) {
  if (!/^image\/(jpeg|png|webp)$/.test(file.type)) return Promise.resolve(file);
  return createImageBitmap(file).catch(function () { throw new Error("That picture is damaged or not supported."); }).then(function (im) {
    var k = Math.min(1, 2000 / Math.max(im.width, im.height));
    if (k === 1 && file.size < 1500000) return file;
    var c = document.createElement("canvas"); c.width = Math.round(im.width * k); c.height = Math.round(im.height * k);
    c.getContext("2d").drawImage(im, 0, 0, c.width, c.height);
    return new Promise(function (res) { c.toBlob(res, file.type === "image/jpeg" ? "image/jpeg" : "image/webp", 0.86); });
  });
}
var assets = {
  list: function () {
    return call("GET", "?files=1").then(function (files) {
      var out = files.map(function (f) { return { id: f.name, contentType: TYPES[f.name.split(".").pop()] || "", sizeBytes: f.size }; });
      return { assets: out, usage: { files: out.length, bytes: out.reduce(function (n, a) { return n + a.sizeBytes; }, 0) } }; });
  },
  upload: function (file) {
    return shrink(file).then(function (blob) {
      var ext = Object.keys(TYPES).filter(function (k) { return TYPES[k] === blob.type; })[0];
      if (!ext) throw new Error("Use JPG, PNG, WebP, GIF, MP4 or PDF.");
      if (blob.size > 10e6) throw new Error("Files must be under 10 MB. For longer videos use a YouTube or Vimeo link.");
      var id = Array.from(crypto.getRandomValues(new Uint8Array(16)), function (b) { return b.toString(16).padStart(2, "0"); }).join("") + "." + ext;
      return blob.arrayBuffer().then(function (buf) {
        var data = b64(new Uint8Array(buf));
        return queue(function () { return call("PUT", "?path=site/_blob/" + id, data); }).then(function () {
          assetsMade["/_blob/" + id] = "data:" + blob.type + ";base64," + data; return { id: id }; });
      });
    });
  },
  delete: function (id) {
    var used = JSON.stringify(state).indexOf("/_blob/" + id) > -1 || JSON.stringify(baked()).indexOf("/_blob/" + id) > -1;
    if (used && !confirm("This file is used on your site or in a draft. Delete it anyway? It will show as missing.")) return Promise.reject(new Error("Kept."));
    return queue(function () { return call("DELETE", "?path=site/_blob/" + id); }); }
};
// A new upload takes a minute or two to reach the live site; show it from memory until then.
new MutationObserver(function () {
  Object.keys(assetsMade).forEach(function (u) {
    if (assetsMade[u].indexOf("data:image") !== 0) return;
    document.querySelectorAll('img[src="' + u + '"]').forEach(function (i) { i.src = assetsMade[u]; });
  });
}).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ["src"] });

function withContent(source, json) {
  var re = /(<script type="application\/json" id="cms">)[\s\S]*?(<\/script>)/;
  if (!re.test(source)) throw new Error("The page has no content block.");
  return source.replace(re, function (m, a, b) { return a + json + b; });
}
function showPreview(html) {
  var box = document.createElement("div"); box.style.cssText = "position:fixed;inset:0;z-index:99999;background:#000;display:flex;flex-direction:column";
  var x = document.createElement("button"); x.textContent = "Close preview (nothing has been published)";
  x.style.cssText = "padding:.8rem;font:600 15px system-ui;cursor:pointer"; x.onclick = function () { box.remove(); };
  var f = document.createElement("iframe"); f.sandbox = "allow-scripts"; f.title = "Preview"; f.style.cssText = "flex:1;border:0;background:#fff"; f.srcdoc = html;
  box.append(x, f); document.body.appendChild(box);
}
function cmsText(source) { var m = String(source).match(/<script type="application\/json" id="cms">([\s\S]*?)<\/script>/); return m ? m[1] : null; }
var publishing = false;
// Replaces the live page. "build" receives the current page and returns the new one.
function replacePage(build) {
  if (publishing) return Promise.reject(new Error("Already publishing."));
  publishing = true; note("Publishing...");
  return queue(function () {
    return reach(API).then(function (r) {
      if (!r.ok) throw new Error("Could not read the current page.");
      var sha = r.headers.get("X-Sha");
      return r.text().then(function (src) {
        var next = build(src);
        if (next === null) return false;
        if (next.indexOf("/*cmsx:") < 0 || cmsText(next) === null) throw new Error("That page is missing parts the console needs, so it was not published.");
        return call("PUT", "", b64(new TextEncoder().encode(next)), sha).then(function () { SITE.src = next; return next; });
      });
    });
  }).then(function (next) {
    publishing = false; if (next === false) { note(""); return false; }
    try { localStorage.setItem("cmsWait", JSON.stringify({ c: cmsText(next), t: Date.now() })); } catch (e) {}
    dirty = {}; alert("Saved. The console will reload and tell you when the change is live."); location.reload(); return true;
  }, function (e) { publishing = false; note(e.message, "error"); throw e; });
}
function watchLive() {
  var w; try { w = JSON.parse(localStorage.getItem("cmsWait")); } catch (e) { w = null; }
  if (!w || Date.now() - w.t > 1800000) return;
  var tick = function () {
    fetch("/?live=" + Date.now(), { cache: "no-store" }).then(function (r) { return r.text(); }).then(function (t) {
      if (cmsText(t) === w.c) { try { localStorage.removeItem("cmsWait"); } catch (e) {} note("Your latest publish is now live.", "ok"); setTimeout(function () { note(""); }, 8000); return; }
      if (Date.now() - w.t > 360000) { note("Still not live after 6 minutes. The automatic publish may have failed; run CONSOLE-SETUP.bat again or check GitHub Actions.", "error"); return; }
      note("Publishing to the live site, usually 1 to 3 minutes..."); setTimeout(tick, 10000);
    }).catch(function () { setTimeout(tick, 15000); });
  };
  tick();
}
var artifact = { publish: function (html) {
  var content = cmsText(html);
  if (content === null) return Promise.reject(new Error("The page has no content block."));
  if (previewing) { previewing = false; showPreview(withContent(SITE.src, content)); return Promise.resolve(); }
  if (!confirm("Publish these changes to the live site?")) return Promise.resolve();
  return replacePage(function (src) {
    if (cmsText(src) !== cmsText(SITE.src) && !confirm("The site was changed somewhere else after you opened this console. Publishing now will replace those changes. Continue?")) return null;
    return withContent(src, content);
  });
} };

function pagesNow() { return (state.docs["site/pages"] || {}).list; }
function baked() { try { return JSON.parse(document.getElementById("cms").textContent); } catch (e) { return {}; } }
var START = baked();
var draftPages, draftTheme, dirty = {}, timers = {};
function touch(kind, save) { dirty[kind] = true; clearTimeout(timers[kind]); timers[kind] = setTimeout(save, 4000); }
addEventListener("beforeunload", function (e) {
  if (dirty.pages || dirty.design || publishing || (window.__dirty && window.__dirty())) { e.preventDefault(); e.returnValue = ""; }
});
function extra() { return { pages: draftPages || pagesNow() || START.pages || [], theme: draftTheme || state.docs["site/theme"] || START.theme || {} }; }

function panels(kit) {
  var h = kit.h;
  var btn = function (t, fn, main) { return h("button", { type: "button", className: main ? "btn" : "btn o", textContent: t, onclick: fn }); };
  var sure = function (t, fn) { return btn(t, function (e) { var b = e.target; if (b.dataset.s) return fn(); b.dataset.s = 1; b.textContent = "Confirm?";
    setTimeout(function () { delete b.dataset.s; b.textContent = t; }, 4000); }); };
  var text = function (obj, key, label, area) {
    var i = area ? h("textarea", { rows: 4, value: obj[key] || "" }) : h("input", { type: "text", value: obj[key] || "" });
    i.setAttribute("aria-label", label); i.oninput = function () { obj[key] = i.value; changed(obj); };
    return h("div", {}, h("small", { textContent: label, style: "color:#9097A1" }), i);
  };
  var changed = function (obj) { if (obj === draftTheme) touch("design", saveDesign); else touch("pages", save); };
  var move = function (list, i, d, redraw) { var b = btn(d < 0 ? "↑" : "↓", function () { var j = i + d; if (j < 0 || j >= list.length) return; var t = list[i]; list[i] = list[j]; list[j] = t; touch("pages", save); redraw(); });
    b.setAttribute("aria-label", d < 0 ? "Move up" : "Move down"); b.disabled = i + d < 0 || i + d >= list.length; return b; };
  var preview = function () { previewing = true; document.getElementById("cph").click(); };

  /* Pages */
  var pRoot = h("div"), pList = h("div"), pMsg = h("p", { className: "n" });
  var KINDS = { heading: "Heading", text: "Text", image: "Image", gallery: "Image gallery", video: "Video", cards: "Cards", button: "Button / file link", html: "Custom design (HTML)" };
  var load = function () { draftPages = JSON.parse(JSON.stringify(pagesNow() || START.pages || [])); };
  var library = function (block) {
    var box = h("div", { className: "row" }), sel = h("select", { "aria-label": "Uploaded videos and PDFs" }, h("option", { value: "", textContent: "Choose an uploaded file…" }));
    var up = h("input", { type: "file", accept: "video/mp4,application/pdf" });
    var fill = function () { assets.list().then(function (r) {
      r.assets.filter(function (a) { return !/^image/.test(a.contentType); }).forEach(function (a) {
        sel.append(h("option", { value: "/_blob/" + a.id, textContent: a.id.slice(0, 8) + "… " + a.contentType.split("/")[1] + " " + (a.sizeBytes / 1048576).toFixed(1) + " MB" })); }); }); };
    sel.onchange = function () { if (sel.value) { block[block.type === "button" ? "url" : "src"] = sel.value; changed(block); draw(); } };
    up.onchange = function () { if (!up.files[0]) return; pMsg.textContent = "Uploading…";
      assets.upload(up.files[0]).then(function (r) { block[block.type === "button" ? "url" : "src"] = "/_blob/" + r.id; changed(block); pMsg.textContent = "Uploaded."; draw(); })
        .catch(function (e) { pMsg.textContent = e.message; }); };
    fill(); box.append(sel, up); return box;
  };
  var blockEditor = function (page, b, i) {
    var f = [h("b", { textContent: KINDS[b.type] })];
    if (b.type === "heading") f.push(text(b, "v", "Heading"));
    if (b.type === "text") f.push(text(b, "v", "Text (blank line starts a new paragraph)", true));
    if (b.type === "image") f.push(kit.imgField(function () { return b.src || ""; }, function (u) { b.src = u; changed(b); }), text(b, "cap", "Description"));
    if (b.type === "gallery") {
      b.items = b.items || [];
      b.items.forEach(function (it, k) { f.push(h("div", { className: "row" }, kit.imgField(function () { return it.src || ""; }, function (u) { it.src = u; changed(it); }), sure("Remove image", function () { b.items.splice(k, 1); changed(b); draw(); }))); });
      f.push(btn("+ Add image", function () { b.items.push({}); changed(b); draw(); }));
    }
    if (b.type === "video") f.push(text(b, "src", "YouTube / Vimeo link, or upload an MP4 below"), library(b));
    if (b.type === "cards") f.push(text(b, "v", "One card per line:  Title | description", true));
    if (b.type === "button") f.push(text(b, "label", "Button text"), text(b, "url", "Link (https://) or uploaded PDF"), library(b));
    if (b.type === "html") f.push(text(b, "v", "HTML and CSS", true));
    return h("div", { className: "row", style: "align-items:flex-start" },
      h("div", { style: "flex:1;min-width:14rem;display:grid;gap:.4rem" }, f),
      h("div", {}, move(page.blocks, i, -1, draw), move(page.blocks, i, 1, draw), sure("Delete", function () { page.blocks.splice(i, 1); changed(page); draw(); })));
  };
  var open = {};
  var draw = function () {
    pList.replaceChildren.apply(pList, draftPages.map(function (p, i) {
      var head = h("div", { className: "row" }, h("b", { textContent: (p.title || p.nav || "Untitled page") + (p.hidden ? "  (hidden)" : ""), style: "flex:1" }),
        btn(open[p.id] ? "Close" : "Edit", function () { open[p.id] = !open[p.id]; draw(); }),
        btn(p.hidden ? "Show" : "Hide", function () { p.hidden = !p.hidden; changed(p); draw(); }),
        btn("Duplicate", function () { var c = JSON.parse(JSON.stringify(p)); c.id = "p-" + kit.uid(); c.title = (c.title || "Page") + " (copy)"; c.hidden = true; draftPages.splice(i + 1, 0, c); changed(c); draw(); }),
        move(draftPages, i, -1, draw), move(draftPages, i, 1, draw),
        sure("Delete page", function () { draftPages.splice(i, 1); changed(p); draw(); }));
      var box = h("div", { className: "c" }, head);
      if (open[p.id]) {
        var add = h("select", { "aria-label": "Add content" }, h("option", { value: "", textContent: "+ Add content…" }),
          Object.keys(KINDS).map(function (k) { return h("option", { value: k, textContent: KINDS[k] }); }));
        add.onchange = function () { p.blocks.push({ type: add.value }); changed(p); draw(); };
        box.append(text(p, "nav", "Menu label"), text(p, "title", "Page title"), text(p, "eyebrow", "Small line above the title"));
        p.blocks.forEach(function (b, k) { box.append(blockEditor(p, b, k)); });
        box.append(add);
      }
      return box;
    }));
  };
  var save = function () { clearTimeout(timers.pages); return db.doc("site/pages").set({ list: draftPages }).then(function () { dirty.pages = false; pMsg.textContent = "Saved. Use Preview, then Publish."; }).catch(function (e) { pMsg.textContent = e.message; throw e; }); };
  pRoot.append(h("p", { className: "n", textContent: "Add your own pages. Each appears as a new section with its own menu link. To move it among the built-in sections, publish, then use the Layout tab, and the Modules tab to edit built-in content." }),
    pList, h("div", { className: "row" }, btn("+ New page", function () { var p = { id: "p-" + kit.uid(), nav: "New page", title: "New page", blocks: [] }; draftPages.push(p); open[p.id] = true; changed(p); draw(); }),
      btn("Save pages", function () { save().catch(function () {}); }, true), btn("Preview", function () { save().then(preview, function () {}); })), pMsg);

  /* Design */
  var dRoot = h("div"), dBox = h("div", { style: "display:grid;gap:.8rem;max-width:30rem" }), dMsg = h("p", { className: "n" });
  var drawDesign = function () {
    var t = draftTheme;
    var colour = function (key, label, start) {
      var c = h("input", { type: "color", "aria-label": label, value: t[key] || start, style: "width:4rem;height:2.2rem;padding:0" }); c.oninput = function () { t[key] = c.value; changed(t); };
      return h("div", { className: "row" }, h("span", { textContent: label, style: "flex:1" }), c, btn("Default", function () { delete t[key]; changed(t); drawDesign(); }));
    };
    var size = h("select", { "aria-label": "Text size" }, ["", "90", "95", "105", "110", "120"].map(function (v) { return h("option", { value: v, textContent: v ? v + "%" : "Default text size", selected: v === (t.size || "") }); }));
    size.onchange = function () { t.size = size.value; changed(t); };
    var font = h("select", { "aria-label": "Font" }, [["", "Default font"], ["Georgia, 'Times New Roman', serif", "Serif"], ["system-ui, sans-serif", "System"], ["'Trebuchet MS', sans-serif", "Trebuchet"]].map(function (o) { return h("option", { value: o[0], textContent: o[1], selected: o[0] === (t.font || "") }); }));
    font.onchange = function () { t.font = font.value; changed(t); };
    dBox.replaceChildren(colour("accent", "Accent colour", "#477cf5"), colour("gold", "Highlight colour", "#c7a979"), colour("dark", "Dark background", "#090b0f"), colour("light", "Light background", "#f6f5f2"),
      size, font, text(t, "css", "Advanced: your own CSS", true));
  };
  var saveDesign = function () { clearTimeout(timers.design); return db.doc("site/theme").set(draftTheme).then(function () { dirty.design = false; dMsg.textContent = "Saved. Use Preview, then Publish."; }).catch(function (e) { dMsg.textContent = e.message; throw e; }); };
  dRoot.append(dBox, h("div", { className: "row" }, btn("Save design", function () { saveDesign().catch(function () {}); }, true), btn("Preview", function () { saveDesign().then(preview, function () {}); })), dMsg);

  load(); draftTheme = Object.assign({}, state.docs["site/theme"] || START.theme || {});
  ready.then(function () { load(); draw(); draftTheme = Object.assign({}, state.docs["site/theme"] || START.theme || {}); drawDesign(); });
  draw(); drawDesign();
  var words = h("div", {}, h("p", { className: "n", textContent: "Find and replace any wording or built-in photo, or replace the whole page." }),
    h("a", { className: "btn", href: "/admin/words", textContent: "Open words and photos editor" }));

  /* History and backup */
  var hList = h("div"), hMsg = h("p", { className: "n" });
  var download = function (name, body, type) { var a = h("a", { href: URL.createObjectURL(new Blob([body], { type: type })), download: name }); a.click(); setTimeout(function () { URL.revokeObjectURL(a.href); }, 5000); };
  var version = function (sha) { return reach(API + "?at=" + sha).then(function (r) { if (!r.ok) throw new Error("Could not download that version."); return r.text(); }); };
  var fail = function (e) { hMsg.textContent = e.message; };
  var loadHistory = function () {
    hMsg.textContent = "Loading…";
    return call("GET", "?history=1").then(function (items) {
      hMsg.textContent = items.length ? "" : "No earlier versions yet.";
      hList.replaceChildren.apply(hList, items.map(function (c, i) {
        return h("div", { className: "c" }, h("div", { className: "row" },
          h("span", { style: "flex:1;min-width:12rem", textContent: new Date(c.date).toLocaleString() + " · " + c.message + (i ? "" : "  (current)") }),
          btn("Preview", function () { version(c.sha).then(showPreview, fail); }),
          btn("Download", function () { version(c.sha).then(function (t) { download("index-" + c.sha.slice(0, 7) + ".html", t, "text/html"); }, fail); }),
          i ? sure("Restore", function () { version(c.sha).then(function (old) { return replacePage(function () { return old; }); }).catch(fail); }) : ""));
      }));
    }).catch(fail);
  };
  var hRoot = h("div", {}, h("p", { className: "n", textContent: "Every publish is kept. Preview an earlier version, then Restore it if something went wrong. Drafts are not changed by a restore." }),
    h("div", { className: "row" }, btn("Load history", loadHistory, true),
      btn("Download full backup", function () { download("site-backup.json", JSON.stringify({ drafts: state, published: baked() }, null, 2), "application/json"); }),
      btn("Download current page", function () { download("index.html", SITE.src, "text/html"); })), hMsg, hList);
  return { Pages: pRoot, Design: dRoot, History: hRoot, "Words & photos": words };
}

window.claude = { preAuth: true, panels: panels, extra: extra, use: function (n) {
  var kit = { user: { canEdit: function () { return Promise.resolve(true); } }, db: db, assets: assets, artifact: artifact }[n];
  return ready.then(function () { return kit; });
} };
window.__preview = function () { previewing = true; document.getElementById("cph").click(); };
document.addEventListener("DOMContentLoaded", function () {
  var go = document.getElementById("cph"); if (!go) return;
  var css = document.createElement("style");
  css.textContent = "#cn2 .btn:disabled{opacity:.35;cursor:default}#cn2 :focus-visible{outline:2px solid #6ea8ff;outline-offset:2px}#cn2 textarea,#cn2 input[type=text]{width:100%;box-sizing:border-box}#cn2 small{overflow-wrap:anywhere}" +
    "@media(max-width:40rem){#cn2 .chd{flex-wrap:wrap}#cn2 .chd .btn{padding:.55rem .8rem;font-size:.8rem}#cn2 .row>*{max-width:100%}#cn2 .btn{min-height:2.6rem}#cn2 input,#cn2 select,#cn2 textarea{font-size:16px!important;max-width:100%}#cmsnote{right:1rem}}";
  document.head.appendChild(css); watchLive();
  var add = function (label, fn) { var b = document.createElement("button"); b.type = "button"; b.className = "btn o"; b.textContent = label; b.onclick = fn; go.parentNode.insertBefore(b, go); };
  add("Preview", window.__preview);
  add("View site", function () { window.open("/", "_blank", "noopener"); });
});
})();
