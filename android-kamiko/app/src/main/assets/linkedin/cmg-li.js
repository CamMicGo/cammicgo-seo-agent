/*
 * CamMicGo LinkedIn reader (read-only), injected into the signed-in LinkedIn WebView of the Android app.
 * The same file is loaded by the Node fixture tests (tests/linkedin-reader.test.ts), so what is tested is
 * exactly what ships in the APK.
 *
 * Rules:
 *  - Detection relies on accessible names, roles, links and LinkedIn URNs first, CSS classes last
 *    (LinkedIn renames classes often and serves different layouts on mobile and desktop).
 *  - Every click goes through safeClick(), which refuses overflow ("three dots") menus, reaction toggles,
 *    sharing, editing, deleting and reporting controls. Nothing here posts, reacts or changes anything.
 *  - Results say what was really read: "complete" is only true when counts match LinkedIn's counters.
 */
(function () {
  'use strict';
  var VERSION = '2026.12.05-18';
  if (window.__cmgLi && window.__cmgLi.version === VERSION) return;

  var env = { noLayout: !!window.__cmgLiNoLayout, delayScale: window.__cmgLiDelayScale == null ? 1 : window.__cmgLiDelayScale };
  // Per-pass caches: the DOM only changes across awaits and clicks, which clear them.
  var memo = new Map(), kindCache = new WeakMap();
  function invalidate() { memo = new Map(); kindCache = new WeakMap(); }
  function cached(key, root, fn) { var m = memo.get(root); if (!m) { m = {}; memo.set(root, m); } if (!(key in m)) m[key] = fn(); return m[key]; }
  // Android throttles or freezes a page's timers when it thinks the page is in the background (down to one
  // wake-up a minute, or none). Every pause is therefore also ended by the app's own check of the page,
  // which runs every 600 ms whatever the page's state (tick, called by runPoll).
  var sleeping = [];
  function wake(t) { if (t.done) return; t.done = true; var i = sleeping.indexOf(t); if (i >= 0) sleeping.splice(i, 1); invalidate(); t.r(); }
  function tick() { var now = Date.now(); sleeping.slice().forEach(function (t) { if (t.due <= now) wake(t); }); }
  var sleep = function (ms) { invalidate(); var d = Math.max(0, ms * env.delayScale); return new Promise(function (r) { var t = { due: Date.now() + d, r: r, done: false }; sleeping.push(t); setTimeout(function () { wake(t); }, d); }); };
  var norm = function (s) { return String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[’‘`]/g, "'").toLowerCase().replace(/\s+/g, ' ').trim(); };
  var attr = function (e, n) { return e && e.getAttribute ? e.getAttribute(n) || '' : ''; };
  var txt = function (e) { if (!e) return ''; var t = e.innerText != null ? e.innerText : e.textContent; return String(t || '').replace(/ /g, ' ').trim(); };
  var lines = function (s) { return String(s || '').split('\n').map(function (x) { return x.replace(/\s+/g, ' ').trim(); }).filter(Boolean); };
  var cls = function (e) { var c = e && e.className; return String(c && c.baseVal != null ? c.baseVal : c || ''); };
  var uniq = function (a) { return a.filter(function (x, i) { return a.indexOf(x) === i; }); };
  var arr = function (x) { return Array.prototype.slice.call(x || []); };
  var qsa = function (root, sel) { try { return arr((root || document).querySelectorAll(sel)); } catch (e) { return []; } };
  var before = function (a, b) { return !!(a.compareDocumentPosition(b) & 4); }; // a precedes b

  function vis(e) {
    if (!e || !e.isConnected) return false;
    if (env.noLayout) {
      for (var p = e; p && p.nodeType === 1; p = p.parentElement) {
        if (p.hidden || /display:\s*none|visibility:\s*hidden/i.test(attr(p, 'style'))) return false;
      }
      return true;
    }
    var r = e.getClientRects();
    if (!r.length) return false;
    var b = e.getBoundingClientRect();
    if (b.width <= 0 || b.height <= 0) return false;
    var s = window.getComputedStyle(e);
    return s.visibility !== 'hidden' && s.display !== 'none';
  }

  /** Accessible name: aria-label, aria-labelledby, title, alt. */
  function label(e) {
    if (!e || !e.getAttribute) return '';
    var out = [attr(e, 'aria-label'), attr(e, 'title'), attr(e, 'alt')];
    var by = attr(e, 'aria-labelledby');
    if (by) by.split(/\s+/).forEach(function (id) { var n = document.getElementById(id); if (n) out.push(txt(n)); });
    return out.filter(Boolean).join(' ').trim();
  }
  /** Icon traits (SVG ids, data-test-icon, li-icon type, image alt/src) of an element and its descendants. */
  function iconMeta(e) {
    if (!e || !e.querySelectorAll) return '';
    var nodes = [e].concat(qsa(e, 'svg,use,img,li-icon,[data-test-icon],[data-icon],[type]').slice(0, 14));
    return nodes.map(function (x) {
      return [attr(x, 'data-test-icon'), attr(x, 'data-icon'), x.tagName === 'LI-ICON' ? attr(x, 'type') : '', attr(x, 'href'), attr(x, 'xlink:href'), x.tagName === 'svg' || x.tagName === 'SVG' ? attr(x, 'id') : '', x.tagName === 'IMG' ? attr(x, 'alt') + ' ' + attr(x, 'src').slice(0, 200) : '', x.tagName === 'svg' || x.tagName === 'SVG' || x.tagName === 'use' ? cls(x) : ''].join(' ');
    }).join(' ').replace(/\s+/g, ' ').trim();
  }
  function ownText(e) { var t = txt(e); return t.length > 120 ? t.slice(0, 120) : t; }

  // ---------------------------------------------------------------- click safety
  var OVERFLOW_RX = /(more|other)\s+(options|actions)|plus\s+d.?options|autres\s+actions|options\s+(for|de|du|des|pour|sur)|\boptions\b|\bmenu\b|overflow|ellipsis|three.?dots|trois.?points|control.?menu|options.?trigger|m[aá]s opciones|weitere optionen|^\s*(\.\.\.|…|⋯|⋮)\s*$/i;
  var DANGER_RX = /\b(modifier|supprimer|signaler|report|delete|edit|copy link|copier le lien|embed|int[eé]grer|unfollow|ne plus suivre|hide|masquer|save|enregistrer|not interested|pas int[eé]ress[eé]|block|bloquer|mute|send|envoyer|repost|republier|share|partager|post comment|publier|follow|suivre|connect|se connecter|message)\b/i;
  var TOGGLE_RX = /^(like|j.aime|react|r[eé]agir|me gusta|gef[aä]llt mir|unlike|je n.aime plus|celebrate|bravo|support|soutien|love|j.adore|insightful|instructif|funny|dr[oô]le|recommander)\b/i;

  function isOverflow(e) {
    if (!e) return true;
    var pop = attr(e, 'aria-haspopup');
    if (pop && pop !== 'false') return true;
    if (attr(e, 'aria-expanded') && /menu/i.test(attr(e, 'aria-controls'))) return true;
    var m = [label(e), ownText(e), attr(e, 'data-view-name'), attr(e, 'data-testid'), attr(e, 'data-control-name'), cls(e)].join(' ');
    if (OVERFLOW_RX.test(m)) return true;
    if (/overflow|ellipsis|three-dots|more-horizontal/i.test(iconMeta(e))) return true;
    return false;
  }
  function refusal(e, purpose) {
    if (!e) return 'missing';
    if (isOverflow(e)) return 'overflow_menu';
    var name = (label(e) || ownText(e)).trim();
    if (purpose !== 'close' && purpose !== 'tab' && DANGER_RX.test(name) && !/\d/.test(name)) return 'unsafe_action';
    if (attr(e, 'aria-pressed') && purpose !== 'tab') return 'reaction_toggle';
    if (TOGGLE_RX.test(name) && !/\d/.test(name) && purpose !== 'tab') return 'reaction_toggle';
    return '';
  }
  var clickLog = [];
  function safeClick(e, purpose) {
    var why = refusal(e, purpose);
    clickLog.push({ purpose: purpose, label: (label(e) || ownText(e)).slice(0, 80), refused: why || undefined });
    if (clickLog.length > 80) clickLog.shift();
    if (why) return false;
    try { if (e.scrollIntoView) e.scrollIntoView({ block: 'center' }); } catch (x) { /* detached */ }
    e.click();
    invalidate();
    return true;
  }
  function clickable(e) { return e && e.closest ? e.closest('button,a,[role=button],[role=tab],[tabindex]') || e : e; }

  // ---------------------------------------------------------------- classification of controls
  var NUM = '(\\d[\\d\\s., ]*\\s*[kK]?)';
  var RX = {
    commentCount: new RegExp('^' + NUM + '\\s*(comments?|commentaires?|comentarios?|kommentare?|commenti)\\b', 'i'),
    repostCount: new RegExp('^' + NUM + '\\s*(reposts?|republications?|partages?|shares?)\\b', 'i'),
    reactionCount: new RegExp('^' + NUM + '\\s*(reactions?|r[eé]actions?|reacciones|reaktionen|reazioni)\\b|\\b(and|et|y|und|e)\\s+' + NUM + '\\s+(others?|autres?( personnes)?|m[aá]s|weitere)\\b', 'i'),
    comment: /^(comment|commenter|commentaire|comentar|kommentieren|commenta)(\b|$)/i,
    reply: /^(reply|r[eé]pondre|responder|antworten|rispondi)(\b|$)/i,
    repost: /^(repost|republier|reposter|compartir|teilen)(\b|$)/i,
    send: /^(send|envoyer|enviar|senden|invia)(\b|$)/i,
  };
  function parseCount(s) {
    var m = String(s || '').replace(/ | /g, ' ').match(/(\d{1,3}(?:[\s.,]\d{3})+(?!\d)|\d+(?:[.,]\d+)?)\s*([kK])?/); // "1 267 1 267" (label read twice) is 1267
    if (!m) return null;
    var raw = m[1].trim();
    if (m[2]) return Math.round(parseFloat(raw.replace(/\s/g, '').replace(',', '.')) * 1000);
    var n = parseInt(raw.replace(/[\s.,]/g, ''), 10);
    return isNaN(n) ? null : n;
  }
  function actionKind(e) {
    if (!e) return 'overflow';
    if (kindCache.has(e)) return kindCache.get(e);
    var k = actionKind0(e);
    kindCache.set(e, k);
    return k;
  }
  function actionKind0(e) {
    if (isOverflow(e)) return 'overflow';
    var l = label(e).trim(), t = ownText(e).trim();
    var cands = [l, t].filter(Boolean);
    for (var i = 0; i < cands.length; i++) {
      var s = cands[i];
      if (RX.commentCount.test(s)) return 'commentCount';
      if (RX.repostCount.test(s)) return 'repostCount';
      if (RX.reactionCount.test(s)) return 'reactionCount';
    }
    for (var j = 0; j < cands.length; j++) {
      var u = cands[j];
      if (RX.reply.test(u)) return 'reply';
      if (RX.comment.test(u)) return 'comment';
      if (RX.repost.test(u)) return 'repost';
      if (RX.send.test(u)) return 'send';
      if (TOGGLE_RX.test(u) || attr(e, 'aria-pressed')) return 'like';
    }
    var meta = norm([attr(e, 'data-view-name'), attr(e, 'data-testid'), cls(e)].join(' '));
    if (/reaction.?count|social.?counts?__reactions|reactions-count|likes-count/.test(meta) && /\d/.test(l + t)) return 'reactionCount';
    if (/comments?.?count|social.?counts?__comments/.test(meta) && /\d/.test(l + t)) return 'commentCount';
    var icon = norm(iconMeta(e));
    if (!t.replace(/\d/g, '').trim() || t.length < 3) {
      if (/comment|speech|chat-bubble/.test(icon)) return /^\d/.test(t) ? 'commentCount' : 'comment';
      if (/repost|reshare/.test(icon)) return 'repost';
    }
    return '';
  }
  function controls(root) { root = root || document; return cached('controls', root, function () { return qsa(root, 'button,a,[role=button],[role=link],[tabindex="0"]').filter(vis); }); }

  // ---------------------------------------------------------------- reactions vocabulary
  var REACTION_TYPES = [
    ['celebrate', /celebrat|bravo|praise|applau|felicit/],
    ['support', /\bsupport|soutien|apoyo|appreciation|unterst/],
    ['love', /\blove\b|j.adore|adore|empathy|encanta|heart/],
    ['insightful', /insightful|instructif|interest|interessant|interesante|lightbulb|idea/],
    ['funny', /funny|drole|entertainment|amusing|lustig|divertid|laugh|rire/],
    ['like', /\blike\b|j.aime|thumbs|recommend|me gusta|gefallt|consumption-like|reactions-like/],
  ];
  function classifyReaction(s) {
    s = norm(s);
    if (!s) return null;
    for (var i = 0; i < REACTION_TYPES.length; i++) if (REACTION_TYPES[i][1].test(s)) return REACTION_TYPES[i][0];
    return null;
  }
  function isReactionIcon(img) {
    var m = norm([attr(img, 'alt'), attr(img, 'src'), attr(img, 'data-test-icon'), attr(img, 'aria-label'), attr(img, 'id'), attr(img, 'type'), cls(img)].join(' '));
    if (/reaction|consumption|emoji|static\.licdn\.com\/aero|\/sc\/h\//.test(m)) return true;
    var w = parseInt(attr(img, 'width'), 10) || (img.getBoundingClientRect && !env.noLayout ? img.getBoundingClientRect().width : 0);
    return w > 0 && w <= 24 && !!classifyReaction(m);
  }

  // ---------------------------------------------------------------- links, people
  var PROFILE_LINK = 'a[href*="/in/"],a[href*="/company/"],a[href*="/school/"],a[href*="/showcase/"]';
  function profileUrl(href) {
    var m = String(href || '').match(/^(?:https?:\/\/(?:[a-z]{2,3}\.|www\.)?linkedin\.com)?\/(in|company|school|showcase)\/([^/?#]+)/i);
    return m ? 'https://www.linkedin.com/' + m[1].toLowerCase() + '/' + m[2] + '/' : '';
  }
  var BADGE_RX = /^(auteur|author|autor|autore|verfasser|•|·|\W?\s*(1er|2e|3e|1st|2nd|3rd|3e\+|3rd\+|\d(er|e|nd|rd|th)\+?)|premium|verified|v[eé]rifi[eé]e?|follow(ing)?|suivi|abonn[eé]e?|relation de (1er|2e|3e) niveau|(1st|2nd|3rd)[- ]degree connection|(1er|2e|3e) et \+|3rd\+|out of network|hors r[eé]seau|she\/her|he\/him|elle|il|they\/them|creator|cr[eé]ateur|top voice|statut vérifié|has a verified status|a un statut v[eé]rifi[eé]|view my (newsletter|services)|open to work|vous|you|t[uú])$/i;
  var TIME_RX = /^(\d+\s*(s|sec|secs|min|mins|mn|h|hr|hrs|hour|hours|heure|heures|j|d|day|days|jour|jours|sem|w|wk|wks|week|weeks|semaine|semaines|mo|mos|month|months|mois|an|ans|y|yr|yrs|year|years|année|années))(\s*[•·].*)?$|^(now|maintenant|à l.instant|just now)$/i;
  var ACTION_LINE_RX = /^(like|j.aime|reply|r[eé]pondre|comment|commenter|repost|republier|send|envoyer|share|partager|see more|voir plus|…\s*(plus|more)|load more.*|afficher.*|voir.*|show.*|view.*|translate.*|traduire.*|voir la traduction|see translation|\d+\s*(reactions?|r[eé]actions?|replies|r[eé]ponses?|comments?|commentaires?)|\|)$/i;
  function cleanName(s) {
    s = String(s || '').replace(/\s+/g, ' ').trim();
    var m = s.match(/^(?:view|voir|visit|photo de profil de|profile picture of|profil de)\s+(?:le profil de\s+|the profile of\s+)?(.+?)(?:['’]s profile|['’]s profile picture|\s*,.*)?$/i);
    if (m && m[1]) s = m[1];
    // Image links of reaction rows: "Lien graphique pour voir le cadre de Alex Zhang, a réagi par : LIKE, visuel".
    var g = s.match(/^(?:lien graphique pour voir (?:le cadre|le profil) de|graphic link to view(?: the)? (?:profile|frame) of|view)\s+(.+?),\s*(?:a r[eé]agi|reacted)\b/i);
    if (g && g[1]) s = g[1];
    s = s.replace(/['’]s (profile|photo).*$/i, '').replace(/\s*[•·].*$/, '').trim();
    // Mobile headers put badges and the degree on the name line: "Ivan P. Vérifié Profil 3e et +".
    for (var i = 0; i < 6; i++) {
      var t = s.replace(/\s+(?:\(?(?:1er|2e|3e|1st|2nd|3rd)(?:\s*(?:et|and|y|und|e)\s*)?\+?\)?)$/i, '')
        .replace(/\s+(?:v[eé]rifi[eé]e?|verified|premium|profil|profile|suivi|following|auteur|author|(?:open|ouvert) to work)$/i, '').trim();
      if (t === s) break;
      s = t;
    }
    s = s.replace(/,\s*(?:à l.écoute de nouvelles opportunités|open to work|recrute|hiring|disponible).*$/i, '').trim();
    return s.slice(0, 150);
  }
  function nameLines(e) {
    return lines(txt(e)).map(function (x) { return x.replace(/^[•·]\s*/, ''); }).filter(function (x) { return x && !BADGE_RX.test(x) && !TIME_RX.test(x) && !/^(view|voir)\s/i.test(x) && !/^(\+\s*)?(follow|suivre|connect|se connecter|message|envoyer un message|pending|en attente|s.abonner)$/i.test(x) && x.length < 150; });
  }
  function bestImg(scope, href, name) {
    var imgs = qsa(scope, 'img').filter(function (i) { return !isReactionIcon(i); });
    var linked = imgs.filter(function (i) { var a = i.closest('a'); return a && profileUrl(a.href || attr(a, 'href')) === href; });
    // Without a photo linked to the profile, only an image named after the person, outside the navigation, the
    // comments and the "X commented on this" line: never someone else's photo (live: the report showed another one).
    var pick = linked[0] || (name ? imgs.find(function (i) { return /profile|dms\/image|media\.licdn/.test(attr(i, 'src')) && norm(attr(i, 'alt')).indexOf(norm(name)) >= 0 && !isChrome(i) && !inCommentBlock(i, scope) && !inContextHeader(i, scope); }) : null) || null;
    if (!pick) return '';
    var src = pick.currentSrc || attr(pick, 'src') || '';
    return /^data:/.test(src) || /ghost-person|ghost_person/.test(src) ? '' : src;
  }
  /**
   * The post author's photo when the post block holds none (live 5 Dec: the avatar sits outside the element read
   * as the post): any image anywhere on the page linked to that same profile, or inside a link named after them
   * ("Voir le profil de Arthur Mensch"). Same person, so a photo of theirs found in the comments is right too.
   */
  function authorPhotoAnywhere(href, name) {
    if (!href) return '';
    var got = bestImg(document.body, href, name);
    if (got) return got;
    var n = norm(name || '');
    if (!n) return '';
    var hit = qsa(document.body, 'a[aria-label],[role=link][aria-label],button[aria-label]').find(function (a) { return norm(attr(a, 'aria-label')).indexOf(n) >= 0 && a.querySelector('img') && !isReactionIcon(a.querySelector('img')); });
    var im = hit && hit.querySelector('img');
    var src = im ? (im.currentSrc || attr(im, 'src') || '') : '';
    return /^https?:/.test(src) && !/ghost-person|ghost_person/.test(src) ? src : '';
  }
  /** Name, profile link and photo for an actor link, never a badge ("Auteur") or a mention. */
  function actorInfo(link, scope) {
    var href = profileUrl(link.href || attr(link, 'href'));
    var same = qsa(scope, PROFILE_LINK).filter(function (a) { return profileUrl(a.href || attr(a, 'href')) === href; });
    var name = '';
    for (var i = 0; i < same.length && !name; i++) name = nameLines(same[i])[0] || '';
    if (!name) for (var j = 0; j < same.length && !name; j++) name = cleanName(label(same[j]) || attr(same[j].querySelector('img'), 'alt'));
    if (!name) { var img = qsa(scope, 'img').find(function (x) { return !isReactionIcon(x) && /\S/.test(attr(x, 'alt')); }); if (img) name = cleanName(attr(img, 'alt')); }
    var badge = /\s*[•·]?\s*(auteur|author|autor|autore|verfasser)$/i;
    var isAuthorBadge = badge.test(name);
    var clean = cleanName(name.replace(badge, ''));
    return { name: clean, profileUrl: href, photoUrl: bestImg(scope, href, clean), authorBadge: isAuthorBadge };
  }

  // ---------------------------------------------------------------- URNs and post URLs
  var URN_RX = /urn(?::|%3A)li(?::|%3A)(activity|ugcPost|share)(?::|%3A)(\d{8,22})/i;
  var ACTIVITY_SLUG_RX = /linkedin\.com\/posts\/[^?#\s"']*?-(activity|ugcpost|share)-(\d{8,22})/i;
  function urnFromString(s) {
    var m = String(s || '').match(URN_RX);
    if (m) return 'urn:li:' + (m[1].toLowerCase() === 'ugcpost' ? 'ugcPost' : m[1].toLowerCase()) + ':' + m[2];
    var p = String(s || '').match(ACTIVITY_SLUG_RX);
    if (p) return 'urn:li:' + (p[1].toLowerCase() === 'ugcpost' ? 'ugcPost' : p[1].toLowerCase()) + ':' + p[2];
    return '';
  }
  function ownUrn(e) {
    if (!e || !e.attributes) return '';
    // An attribute that names a comment (urn:li:comment, urn:li:fsd_comment, commentUrn=…) belongs to a comment,
    // not to the post: seen live, a comment was taken for the post ("scope: urn", no author, its text as the post).
    for (var i = 0; i < e.attributes.length; i++) { var u = urnFromString(e.attributes[i].value); if (u && !/comment/i.test(e.attributes[i].value)) return u; }
    return '';
  }
  /** The post's own URN: on the container, then permalink links, then the first URN inside (not a comment). */
  function urnOf(c) {
    var u = ownUrn(c);
    if (u) return u;
    var links = qsa(c, 'a[href*="/feed/update/"],a[href*="/posts/"]');
    for (var i = 0; i < links.length; i++) { u = urnFromString(links[i].href || attr(links[i], 'href')); if (u) return u; }
    var all = qsa(c, '*').slice(0, 2500);
    for (var j = 0; j < all.length; j++) { u = ownUrn(all[j]); if (u) return u; }
    return '';
  }
  function postUrlOf(urn) { return urn ? 'https://www.linkedin.com/feed/update/' + urn + '/' : ''; }
  function sameTarget(urnA, urnB) { return !!urnA && !!urnB && urnA.split(':').pop() === urnB.split(':').pop(); }

  // ---------------------------------------------------------------- page state
  function pageState() {
    var body = document.body;
    var t = txt(body);
    return {
      url: location.href.split('#')[0].slice(0, 300),
      path: location.pathname,
      ready: document.readyState,
      bodyLength: t.length,
      signedOut: !!document.querySelector('input[name=session_key],form[action*="login"]') || /\/(login|authwall|checkpoint|uas)\b/.test(location.pathname),
      noResults: noResults(),
      errorPage: errorPage(),
    };
  }
  /**
   * LinkedIn error screens and pop-ups ("Cette page est introuvable", "This page could not be found",
   * "Something went wrong") stop a read. A pop-up is closed with its close control; a full error page is
   * reported (errorPage) so the app loads another address.
   */
  var ERROR_RX = /(page (est )?introuvable|cette page n.existe pas|n.a pas pu [eê]tre trouv[eé]e|page (could not|cannot|can.t) be found|could not be found|page not found|this page doesn.t exist|page doesn.t exist|un probl[eè]me est survenu|une erreur s.est produite|something went wrong|try again later|r[eé]essayez plus tard|p[aá]gina no encontrada|seite nicht gefunden|pagina non trovata|p[aá]gina n[aã]o encontrada)/i;
  var CLOSE_RX = /^(fermer|close|dismiss|ignorer|annuler|cancel|ok|compris|got it|cerrar|schlie[sß]en|chiudi|fechar|×|✕|x)$/i;
  function blockerBoxes() {
    return qsa(document, '[role=dialog],[role=alertdialog],[role=alert],[aria-modal=true],dialog[open],[class*="toast"],[class*="modal"],[class*="error"]').filter(function (e) {
      if (!vis(e)) return false;
      var t = txt(e);
      return t.length > 0 && t.length < 500 && ERROR_RX.test(t);
    });
  }
  function errorPage() {
    var t = txt(document.body);
    if (t.length > 3000 || !ERROR_RX.test(t)) return false;
    return !blockerBoxes().length || findPosts().posts.length === 0;
  }
  function dismissBlockers() {
    var closed = 0;
    blockerBoxes().forEach(function (box) {
      var c = controls(box).find(function (e) { var l = (label(e) || ownText(e) || txt(e) || attr(e, 'title') || '').trim(); return vis(e) && !isOverflow(e) && (CLOSE_RX.test(l) || /^(fermer|close|dismiss|ignorer)\b/i.test(l)); });
      if (c && safeClick(c, 'close')) closed++;
    });
    if (closed) invalidate();
    return { closed: closed, errorPage: errorPage() };
  }
  function noResults() {
    if (document.querySelector('[class*="no-results"],[data-view-name*="no-results"],[data-test-id*="no-results"]')) return true;
    var heads = qsa(document, 'h1,h2,h3,[role=heading],p').filter(vis).slice(0, 200);
    return heads.some(function (h) { return /^(no results found|aucun r[eé]sultat|ning[uú]n resultado|keine ergebnisse|nessun risultato|no matching results)/i.test(txt(h)); });
  }
  /** A summary of the page structure (no personal data) so a layout change can be fixed from one report. */
  function domShape(extra) {
    var vn = {};
    qsa(document, '[data-view-name]').forEach(function (e) { var v = attr(e, 'data-view-name'); vn[v] = (vn[v] || 0) + 1; });
    var kinds = {};
    controls(document).forEach(function (e) { var k = actionKind(e) || 'other'; kinds[k] = (kinds[k] || 0) + 1; });
    var urnEls = 0, urnAttrs = {};
    qsa(document, '*').slice(0, 6000).forEach(function (e) {
      for (var i = 0; i < e.attributes.length; i++) if (/urn(?::|%3A)li(?::|%3A)(activity|ugcPost|share)/i.test(e.attributes[i].value)) { urnEls++; urnAttrs[e.attributes[i].name] = (urnAttrs[e.attributes[i].name] || 0) + 1; break; }
    });
    var shape = {
      viewNames: Object.keys(vn).sort(function (a, b) { return vn[b] - vn[a]; }).slice(0, 30).map(function (k) { return k + ':' + vn[k]; }),
      controlKinds: kinds,
      urnElements: urnEls,
      urnAttributes: urnAttrs,
      roles: ['article', 'listitem', 'list', 'dialog', 'tab', 'feed'].reduce(function (o, r) { o[r] = qsa(document, '[role=' + r + ']').length; return o; }, {}),
      articles: qsa(document, 'article').length,
      profileLinks: qsa(document, PROFILE_LINK).length,
      permalinkLinks: qsa(document, 'a[href*="/feed/update/"],a[href*="/posts/"]').length,
      dialogsOpen: qsa(document, '[role=dialog],[aria-modal=true],dialog[open]').filter(vis).length,
      clicks: clickLog.slice(-20),
    };
    if (extra) for (var k in extra) shape[k] = extra[k];
    return shape;
  }

  // ---------------------------------------------------------------- posts
  var LEGACY_POST = '[data-urn*="urn:li:activity"],[data-urn*="urn:li:ugcPost"],[data-urn*="urn:li:share"],[data-id*="urn:li:activity"],[data-view-name*="feed-full-update"],[data-view-name*="feed-update"],[class*="feed-shared-update-v2"],[class*="occludable-update"]';
  function isChrome(e) { return !!e.closest('header,nav,aside,footer,[class*="global-nav"],[role=banner],[role=navigation],[role=complementary]'); }
  function replyButtons(root) { root = root || document; return cached('replies', root, function () { return controls(root).filter(function (e) { return actionKind(e) === 'reply'; }); }); }
  function repliesIn(p, scope) { return replyButtons(scope || document).filter(function (r) { return p.contains(r); }).length; }
  /** Inside a comment (or reply) of the scope, as opposed to the post itself. */
  function inCommentBlock(e, scope) {
    scope = scope || document;
    return commentBlocks(scope).some(function (b) { return b.block !== scope && b.block !== e && b.block.contains(e) && !e.contains(b.reply); });
  }
  function lca(a, b) { for (var p = a; p; p = p.parentElement) if (p.contains(b)) return p; return null; }
  /**
   * The line above a post that names someone else ("Alfonso Villegas a commenté ce post", "X likes this",
   * "Suggested"): that person is not the author. Real case: post urn:li:activity:7534187042025480192 was
   * attributed to the commenter shown in this line instead of its author.
   */
  var CONTEXT_RX = /(\ba comment[eé]|\bont comment[eé]|\ba aim[eé]|\baime(nt)? (ceci|ce post|cette publication|[cç]a)\b|\ba r[eé]agi|\bont r[eé]agi|\ba republi[eé]|\ba partag[eé]|\ba soutenu|\ba c[eé]l[eé]br[eé]|\btrouve(nt)? (ceci|cela)|\bcommented on\b|\blikes? this\b|\bloves? this\b|\bcelebrates? this\b|\bsupports? this\b|\bfinds? this\b|\breacted to this\b|\breposted\b|\breplied\b|\bcoment[oó]\b|\ble gusta\b|\ble encanta\b|\bha compartido\b|\bhat (das )?kommentiert\b|\bgef[aä]llt\b|\bha commentato\b|\bpiace a\b|\bcomentou\b|\bcurtiu\b)/i;
  function inContextHeader(l, c) {
    for (var p = l.parentElement, d = 0; p && p !== c && d < 5; p = p.parentElement, d++) {
      if (/update-components-header|feed-shared-header|social-context|context-header/i.test(cls(p) + ' ' + attr(p, 'data-view-name'))) return true;
      var t = txt(p);
      if (t.length > 220) return false;
      if (lines(t).some(function (x) { return CONTEXT_RX.test(x); })) return true;
    }
    return false;
  }
  /** Profile links that can be the post's author: not navigation, not the "X commented on this" line, not a comment. */
  function authorLinks(c) { return qsa(c, PROFILE_LINK).filter(function (l) { return !isChrome(l) && !inContextHeader(l, c) && !inCommentBlock(l, c); }); }

  /** Post containers by three independent strategies: action bars, URNs, legacy selectors. */
  function findPosts(root) {
    root = root || document;
    var all = controls(root).filter(function (e) { return !isChrome(e); }).map(function (e) { return { e: e, k: actionKind(e) }; }).filter(function (x) { return x.k === 'comment' || x.k === 'repost' || x.k === 'commentCount'; }).filter(function (x) { return !inCommentBlock(x.e, root); });
    var primaries = all.map(function (x) { return x.e; });
    var count = function (p, kinds) { return all.filter(function (x) { return kinds.indexOf(x.k) >= 0 && p.contains(x.e); }).length; };
    var found = [], strategies = { actionBar: 0, urn: 0, legacy: 0 };
    primaries.forEach(function (a) {
      // Highest ancestor that still holds one action bar (at most one "comment" and one "repost").
      var max = a;
      for (var p = a.parentElement; p && p !== document.body && p !== root.parentElement; p = p.parentElement) {
        if (count(p, ['comment']) > 1 || count(p, ['repost']) > 1 || count(p, ['commentCount']) > 1) break;
        max = p;
      }
      var actor = qsa(max, PROFILE_LINK).filter(function (l) { return vis(l) && !isChrome(l) && before(l, a) && !inCommentBlock(l, max) && !inContextHeader(l, max); })[0];
      if (!actor) return;
      var c = lca(actor, a);
      if (c && txt(c).length >= 40) { found.push({ el: c, actor: actor, via: 'actionBar' }); strategies.actionBar++; }
    });
    qsa(root, '*').slice(0, 8000).forEach(function (e) {
      if (!ownUrn(e) || isChrome(e)) return;
      if (/^(A|BUTTON|IMG|SPAN|svg|SVG|USE|TIME)$/.test(e.tagName)) return;
      if (txt(e).length < 40 || inCommentBlock(e, root)) return;
      found.push({ el: e, via: 'urn' }); strategies.urn++;
    });
    qsa(root, LEGACY_POST).filter(vis).forEach(function (e) { if (txt(e).length >= 40 && !inCommentBlock(e, root)) { found.push({ el: e, via: 'legacy' }); strategies.legacy++; } });

    // Action-bar posts first (they hold the author and the actions); URN/legacy elements only add their
    // URN to the post they belong to, and stand alone only when no action-bar post overlaps them.
    found.forEach(function (f) { f.len = txt(f.el).length; });
    found.sort(function (x, y) { return (x.via === 'actionBar' ? 0 : 1) - (y.via === 'actionBar' ? 0 : 1) || x.len - y.len; });
    var posts = [];
    found.forEach(function (f) {
      if (isChrome(f.el)) return;
      var outer = posts.filter(function (p) { return p.el.contains(f.el); });
      var inner = posts.filter(function (p) { return f.el.contains(p.el) && p.el !== f.el; });
      if (outer.length) { var o = outer[outer.length - 1]; o.vias[f.via] = 1; if (!o.urn) o.urn = ownUrn(f.el); return; }
      if (inner.length === 1) { inner[0].vias[f.via] = 1; if (!inner[0].urn) inner[0].urn = ownUrn(f.el); return; }
      if (inner.length > 1) return;
      var v = {}; v[f.via] = 1;
      posts.push({ el: f.el, actor: f.actor || null, urn: ownUrn(f.el), vias: v });
    });
    posts.sort(function (x, y) { return before(x.el, y.el) ? -1 : 1; });
    return { posts: posts, strategies: strategies, primaries: primaries.length };
  }

  // Video posts: the player's own controls ("Play", "Pause", "Fullscreen", "0:12 / 1:30", "Loaded: 45%")
  // are not the post text, and they change while the video plays.
  var PLAYER_SEL = 'video,[class*="video-js"],[class*="vjs-"],[data-vjs-player],[class*="media-player"],[class*="video-player"],[class*="player-controls"],[class*="media-controls"],[data-view-name*="video-player"],[data-testid*="video-player"]';
  var PLAYER_LINE_RX = /^(play|pause|replay|lire|lecture|lancer la vid[eé]o|mettre en pause|reprendre|rejouer|fullscreen|full screen|non-fullscreen|exit full ?screen|plein [eé]cran|quitter le (mode )?plein [eé]cran|mute|unmute|couper le son|activer le son|r[eé]activer le son|volume.*|captions?.*|sous-titres?.*|subtitles?.*|settings|param[eè]tres|playback (speed|rate).*|vitesse de lecture.*|loaded.*|charg[eé].*|current time.*|temps (actuel|[eé]coul[eé]).*|remaining time.*|temps restant.*|duration.*|dur[eé]e.*|stream type.*|live|direct|seek to live.*|picture[- ]in[- ]picture|incrustation.*|\d+(?:[.,]\d+)?\s*x|normal|close modal dialog|this is a modal window.*|beginning of dialog window.*|end of dialog window.*|video player|lecteur vid[eé]o|progress bar|barre de progression|-?\d{1,2}:\d{2}(?::\d{2})?(?:\s*\/\s*-?\d{1,2}:\d{2}(?::\d{2})?)?|\d{1,3}(?:[.,]\d+)?\s*%)$/i;
  function hasPlayer(c) { return !!(c && c.querySelector && c.querySelector(PLAYER_SEL)); }
  /** The player blocks of a post: player elements inside it, with short text (controls), not the whole post. */
  function players(c) { return qsa(c, PLAYER_SEL).filter(function (e) { return e !== c && txt(e).length < 600; }); }
  function inPlayer(e, c) { return players(c).some(function (pl) { return pl === e || pl.contains(e); }); }
  function cleanPostText(t, video) {
    var ls = lines(t);
    if (video) ls = ls.filter(function (x) { return !PLAYER_LINE_RX.test(x.trim()); });
    return ls.join('\n');
  }
  /** What identifies a post when it has no URN: author + its text without anything that moves (timers, counters). */
  function postKey(x) {
    return x.urn || norm(x.author || '') + '|' + textKey(x);
  }
  function textKey(x) {
    var t = norm(String(x.text || '')).replace(/\d{1,2}:\d{2}(?::\d{2})?/g, ' ').replace(/\d+(?:[.,]\d+)?\s*%/g, ' ').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
    return t.slice(0, 160);
  }
  /** Same post read twice (scrolling, a playing video, a second layout): same URN, or same author and same text start, or same author, counters and time with no text to compare. */
  function samePost(a, b) {
    if (a.urn && b.urn) return sameTarget(a.urn, b.urn);
    if (norm(a.author || '') !== norm(b.author || '')) return false;
    var ka = textKey(a), kb = textKey(b), n = Math.min(ka.length, kb.length, 80);
    if (n >= 20 && ka.slice(0, n) === kb.slice(0, n)) return true;
    if (n < 20 && a.reactionCount != null && a.reactionCount === b.reactionCount && a.commentCount === b.commentCount && (a.time || '') === (b.time || '')) return true;
    return false;
  }
  function mergePosts(list) {
    var out = [];
    list.forEach(function (x) {
      var d = out.find(function (y) { return samePost(x, y); });
      if (!d) { out.push(x); return; }
      ['urn', 'postUrl', 'authorProfileUrl', 'authorPhotoUrl', 'authorHeadline', 'time', 'reactionCount', 'commentCount', 'repostCount'].forEach(function (k) { if (d[k] == null || d[k] === '') d[k] = x[k]; });
      if ((x.text || '').length > (d.text || '').length) d.text = x.text;
      d.duplicatesMerged = (d.duplicatesMerged || 0) + 1;
    });
    return out;
  }

  var BODY_SEL = '[class*="commentary"],[class*="update-components-text"],[class*="feed-shared-text"],[class*="feed-shared-inline-show-more-text"],[data-view-name*="commentary"],[data-testid*="commentary"],[data-test-id*="commentary"],[dir="ltr"],[dir="auto"]';
  function extractPost(p) {
    var c = p.el;
    var actor = p.actor || authorLinks(c)[0] || qsa(c, PROFILE_LINK).filter(function (l) { return !isChrome(l) && !inContextHeader(l, c); })[0] || null;
    // The person of the "X commented on this" line, kept apart so it is never taken for the author.
    var contextActor = qsa(c, PROFILE_LINK).filter(function (l) { return !isChrome(l) && inContextHeader(l, c); })
      .map(function (l) { return nameLines(l)[0] || cleanName(label(l) || attr(l.querySelector('img'), 'alt')); }).filter(Boolean)[0] || '';
    var info = actor ? actorInfo(actor, c) : { name: '', profileUrl: '', photoUrl: '' };
    var actorBox = actor ? qsa(c, PROFILE_LINK).filter(function (a) { return profileUrl(a.href || attr(a, 'href')) === info.profileUrl; }).reduce(function (acc, a) { return acc ? lca(acc, a) : a; }, null) : null;
    if (actorBox === c) actorBox = actor;
    var nameLink = actor ? qsa(c, PROFILE_LINK).filter(function (a) { return profileUrl(a.href || attr(a, 'href')) === info.profileUrl && nameLines(a).length; })[0] || actor : null;
    var headRoot = nameLink;
    for (var hp = nameLink && nameLink.parentElement; hp && hp !== c; hp = hp.parentElement) {
      if (txt(hp).length > 400 || controls(hp).some(function (e) { var k = actionKind(e); return k && k !== 'overflow' && k !== ''; }) || qsa(hp, BODY_SEL).some(function (b) { return txt(b).length > 200; })) break;
      headRoot = hp;
    }
    var headLines = headRoot ? lines(txt(headRoot)) : [];
    var headline = headLines.filter(function (x) { return x !== info.name && !BADGE_RX.test(x) && !TIME_RX.test(x.replace(/^[•·]\s*/, '')) && !/^(follow|suivre|\+ follow|\+ suivre)$/i.test(x); })[0] || '';
    var timeEl = c.querySelector('time');
    var time = timeEl ? (attr(timeEl, 'datetime') || txt(timeEl)) : (headLines.map(function (x) { return x.replace(/^[•·]\s*/, ''); }).find(function (x) { return TIME_RX.test(x); }) || '');
    var video = hasPlayer(c);
    var bodies = qsa(c, BODY_SEL).filter(function (b) { return !(actorBox && actorBox.contains(b)) && !(actor && b.contains(actor)) && !inCommentBlock(b, c) && repliesIn(b, c) === 0 && !(video && inPlayer(b, c)) && cleanPostText(txt(b), video).length > 0; });
    bodies.sort(function (x, y) { return cleanPostText(txt(y), video).length - cleanPostText(txt(x), video).length; });
    var text = bodies.length ? cleanPostText(txt(bodies[0]), video) : '';
    if (!text) {
      // What is left once the header, action bars, counters and comments are set aside.
      var avoid = (headRoot ? [headRoot] : []).concat(qsa(c, PROFILE_LINK).filter(function (a) { return profileUrl(a.href || attr(a, 'href')) === info.profileUrl; }))
        .concat(commentBlocks(c).map(function (x) { return x.block; }))
        .concat(video ? players(c) : [])
        .concat(controls(c).filter(function (e) { var k = actionKind(e); return k && k !== 'overflow'; }).map(function (e) { return e.parentElement && e.parentElement !== c ? e.parentElement : e; }));
      var parts = [];
      var walk = function (n) { arr(n.children).forEach(function (ch) { if (avoid.some(function (x) { return x === ch || x.contains(ch); })) return; if (avoid.some(function (x) { return ch.contains(x); })) { walk(ch); return; } if (vis(ch)) parts.push(txt(ch)); }); };
      walk(c);
      var skip = {};
      headLines.forEach(function (x) { skip[x] = 1; });
      text = lines(cleanPostText(parts.join('\n'), video)).filter(function (x) { return !skip[x] && !ACTION_LINE_RX.test(x) && !RX.reactionCount.test(x) && !RX.commentCount.test(x) && !TIME_RX.test(x); }).join('\n');
    }
    var imgs = qsa(c, 'img').filter(function (i) {
      if (isReactionIcon(i) || (actorBox && actorBox.contains(i)) || inCommentBlock(i, c)) return false;
      var w = parseInt(attr(i, 'width'), 10) || i.naturalWidth || (!env.noLayout ? i.getBoundingClientRect().width : 0);
      return /feedshare|image-shrink|articleshare|videocover|dms\/image\/[^"]*(feedshare|image)/i.test(attr(i, 'src')) || w >= 150;
    });
    var counts = { reactions: null, comments: null, reposts: null };
    controls(c).concat(qsa(c, 'span,div,li').filter(function (e) { return !e.children.length; })).forEach(function (e) {
      if (inCommentBlock(e, c)) return;
      var k = actionKind(e), s = label(e) + ' ' + ownText(e);
      if (k === 'reactionCount' && counts.reactions == null) { counts.reactions = reactionTotal(e); counts.reactEl = e; }
      if (k === 'commentCount' && counts.comments == null) counts.comments = parseCount((s.match(/(\d[\d\s.,]*\s*[kK]?)\s*(?:comments?|commentaires?|comentarios?|kommentare?)/i) || [])[1] || s);
      if (k === 'repostCount' && counts.reposts == null) counts.reposts = parseCount(s);
    });
    if (counts.reactions == null) {
      // Mobile: reaction icons followed by a bare number.
      var bare = qsa(c, 'span,div,button,a').find(function (e) { return !e.children.length && /^\d[\d\s.,]*$/.test(txt(e)) && !inCommentBlock(e, c) && e.previousElementSibling && qsa(e.previousElementSibling, 'img,svg').concat([e.previousElementSibling]).some(function (i) { return isReactionIcon(i); }); });
      if (bare) { counts.reactions = parseCount(txt(bare)); counts.reactEl = bare; }
    }
    if (counts.comments == null) {
      // Mobile post pages: the counter is plain text split over nested spans ("<span>82</span> commentaires"),
      // sometimes after the reaction total ("1 234 · 82 commentaires"). Seen live: displayedCount stayed null.
      var CC = /^(?:[\d\s.,]+[kK]?\s*[•·]\s*)?(\d[\d\s.,]*\s*[kK]?)\s*(?:commentaires?|comments?|comentarios?|coment[aá]rios?|kommentare?|commenti)\b(?:\s*[•·].*)?$/i;
      var hit = qsa(c, 'span,div,li,p,a,button,[aria-label]').filter(function (e) {
        var t = (txt(e) || '').replace(/\s+/g, ' ').trim(), l = label(e).replace(/\s+/g, ' ').trim();
        return ((t.length < 60 && CC.test(t)) || (l.length < 60 && CC.test(l))) && !inCommentBlock(e, c) && !isChrome(e);
      }).sort(function (x, y) { return txt(x).length - txt(y).length; })[0];
      if (hit) { var hm = ((txt(hit) || '').replace(/\s+/g, ' ').trim().match(CC) || label(hit).replace(/\s+/g, ' ').trim().match(CC)); if (hm) counts.comments = parseCount(hm[1]); }
    }
    if (counts.reposts == null) {
      // "12 republications" written over nested spans or after the other counters ("… · 12 republications").
      var RC = /(?:^|[•·]\s*)(\d[\d\s.,]*\s*[kK]?)\s*(?:republications?|reposts?|partages?|compartidos?|weitergeleitet|condivisioni|compartilhamentos?)\b/i;
      var hitR = qsa(c, 'span,div,li,p,a,button,[aria-label]').filter(function (e) {
        var t = (txt(e) || '').replace(/\s+/g, ' ').trim(), l = label(e).replace(/\s+/g, ' ').trim();
        return ((t.length < 80 && RC.test(t)) || (l.length < 80 && RC.test(l))) && !inCommentBlock(e, c) && !isChrome(e);
      }).sort(function (x, y) { return txt(x).length - txt(y).length; })[0];
      if (hitR) { var rm = (txt(hitR) || '').replace(/\s+/g, ' ').trim().match(RC) || label(hitR).replace(/\s+/g, ' ').trim().match(RC); if (rm) counts.reposts = parseCount(rm[1]); }
    }
    var urn = p.urn || urnOf(c);
        // Mobile (live 5 Dec, screenshot): the bar under the post shows bare numbers next to icons only:
    // [thumb] 5 009  [bubble] 223  [two arrows in a loop] 154  [send]. No words: read them in that order, the
    // label of the button around each (Commenter, Republier…) confirms which is which when there is one.
    if (counts.comments == null || counts.reposts == null) {
      var NUMRX = /^\d[\d\s.,\u00a0\u202f]*[kK]?$/;
      var iconNums = qsa(c, 'span,div,p,button,a').filter(function (e) {
        if (e.children.length || !NUMRX.test(txt(e).trim()) || inCommentBlock(e, c)) return false;
        for (var q = e.parentElement, d = 0; q && q !== c && d < 3; q = q.parentElement, d++) {
          if (txt(q).trim() !== txt(e).trim()) break;
          if (q.querySelector('svg,img,[role=img]')) return true;
        }
        return false;
      });
      // The bar is found from the reaction total already read (live: the first bare number was not always in it),
      // else from the first number next to an icon; every element whose own text is a bare number counts.
      var ownNum = function (e) { var t = (ownText(e) || '').trim(); return t && NUMRX.test(t) && !inCommentBlock(e, c) ? t : null; };
      var numEls = qsa(c, 'span,div,p,button,a,strong,b').filter(function (e) { return ownNum(e) && !(e.children.length && qsa(e, '*').some(function (x) { return x !== e && ownNum(x); })); });
      var inReactBtn = function (e) { for (var q5 = e, d5 = 0; q5 && q5 !== c && d5 < 4; q5 = q5.parentElement, d5++) if (/r[ée]action|r[ée]agir|reaction|react\b|j.aime|like/i.test((attr(q5, 'aria-label') || '') + ' ' + (attr(q5, 'title') || ''))) return true; return false; };
      var first = (counts.reactions != null ? numEls.find(function (e) { return parseCount(ownNum(e)) === counts.reactions; }) : null) || numEls.find(inReactBtn) || iconNums[0], bar = null;
      if (first) for (var q2 = first.parentElement, d2 = 0; q2 && q2 !== c.parentElement && d2 < 7; q2 = q2.parentElement, d2++) {
        var inside = numEls.filter(function (x) { return q2.contains(x); });
        // From the reaction total on, at most three numbers (reactions, comments, reposts): numbers before it
        // (header, badges) are not part of the bar.
        inside = inside.filter(function (x) { return x === first || (first.compareDocumentPosition(x) & 4); }).slice(0, 3);
        if (inside.length >= 2 && txt(q2).replace(/\s+/g, ' ').length < 260) { bar = inside.map(function (x) { return { e: x, t: ownNum(x) }; }); break; }
      }
      if (bar) bar = bar.map(function (x) { return x.e; });
      // Live 5 Dec 02:15: still not found. Last way, from the element that gave the reaction total: the bare
      // numbers of the text nodes that follow it in the bar (reactions, comments, reposts), at most 3.
      if (!bar && counts.reactEl) {
        var tn = [];
        for (var q6 = counts.reactEl, d6 = 0; q6 && q6 !== c.parentElement && d6 < 7; q6 = q6.parentElement, d6++) {
          var w6 = document.createTreeWalker(q6, NodeFilter.SHOW_TEXT, null), nd, list6 = [];
          while ((nd = w6.nextNode())) { var tt = (nd.nodeValue || '').trim(); if (tt && NUMRX.test(tt) && !inCommentBlock(nd.parentElement, c)) list6.push(nd); }
          // Only the numbers from the reaction total on.
          var fromR = list6.filter(function (x) { return counts.reactEl.contains(x) || (counts.reactEl.compareDocumentPosition(x) & 4); });
          if (fromR.length && parseCount(fromR[0].nodeValue.trim()) !== counts.reactions && !counts.reactEl.contains(fromR[0])) fromR.unshift(null);
          if (fromR.length >= 3 && txt(q6).replace(/\s+/g, ' ').length < 260) { tn = fromR.slice(0, 3); break; }
        }
        if (tn.length === 3) {
          if (tn[1] && counts.comments == null) { counts.comments = parseCount(tn[1].nodeValue.trim()); counts.commentsBy = 'icon_bar_text'; }
          if (tn[2] && counts.reposts == null) { counts.reposts = parseCount(tn[2].nodeValue.trim()); counts.repostsBy = 'icon_bar_text'; }
        }
        if (!counts.barText) for (var q7 = counts.reactEl, d7 = 0; q7 && d7 < 5; q7 = q7.parentElement, d7++) { var t7 = txt(q7).replace(/\s+/g, ' ').trim(); if (t7.length > 20 || d7 === 4) { counts.barText = (d7 + ':' + t7).slice(0, 200) + ' | ' + skeleton(q7).slice(0, 600); break; } }
      }
      counts.barText = first ? (function () { for (var q4 = first.parentElement, d4 = 0; q4 && d4 < 4; q4 = q4.parentElement, d4++) if (txt(q4).replace(/\s+/g, ' ').length > 25) return txt(q4).replace(/\s+/g, ' ').slice(0, 160); return null; })() : null;
      if (bar) {
        var kindOf = function (e) { for (var q3 = e, d3 = 0; q3 && q3 !== c && d3 < 4; q3 = q3.parentElement, d3++) { var l = (attr(q3, 'aria-label') || '') + ' ' + (attr(q3, 'title') || ''); if (/republi|repost|partag|share|reshare|compartir|teilen/i.test(l)) return 'reposts'; if (/comment|comentar|kommentar/i.test(l)) return 'comments'; if (/r[ée]action|r[ée]agir|j.aime|like|reaccion|reaktion/i.test(l)) return 'reactions'; } return null; };
        var order = ['reactions', 'comments', 'reposts'], taken = {};
        bar.forEach(function (e, idx) {
          var k = kindOf(e) || (bar.length >= 3 ? order[idx] : null);
          if (!k && bar.length === 2) k = counts.reactions != null && parseCount((ownText(e) || txt(e)).trim()) === counts.reactions ? 'reactions' : idx === 0 ? 'reactions' : 'comments';
          if (!k || taken[k]) return; taken[k] = 1;
          var v = parseCount((ownText(e) || txt(e)).trim());
          if (v == null) return;
          if (k === 'reactions' && counts.reactions == null) counts.reactions = v;
          if (k === 'comments' && counts.comments == null) { counts.comments = v; counts.commentsBy = 'icon_bar'; }
          if (k === 'reposts' && counts.reposts == null) { counts.reposts = v; counts.repostsBy = 'icon_bar'; }
        });
      }
    }
    return {
      postUrl: postUrlOf(urn),
      urn: urn || null,
      author: info.name || null,
      authorProfileUrl: info.profileUrl || null,
      authorPhotoUrl: info.photoUrl || authorPhotoAnywhere(info.profileUrl, info.name) || null,
      authorHeadline: headline.slice(0, 220) || null,
      time: String(time || '').replace(/\s*[•·].*$/, '').trim().slice(0, 80) || null,
      text: text.slice(0, 5000),
      images: imgs.slice(0, 8).map(function (i) { return i.currentSrc || attr(i, 'src'); }).filter(Boolean),
      imageCount: imgs.length,
      reactionCount: counts.reactions,
      commentCount: counts.comments,
      repostCount: counts.reposts,
      counterBar: counts.comments == null || counts.reposts == null ? (counts.barText || undefined) : undefined,
      detectedBy: Object.keys(p.vias || {}),
      contextActor: contextActor && contextActor !== info.name ? contextActor : undefined,
      video: video || undefined,
    };
  }
  /** "Marie Curie and 13 others" → 14; "14 reactions" → 14; a bare "14" next to reaction icons → 14. */
  function reactionTotal(e) {
    var s = (label(e) + ' ' + ownText(e)).replace(/ | /g, ' ');
    var others = s.match(/\b(?:and|et|y|und|e)\s+(\d[\d\s.,]*)\s+(?:others?|autres?|m[aá]s|weitere)/i);
    if (others) return parseCount(others[1]) + 1;
    var n = s.match(/(\d[\d\s.,]*\s*[kK]?)\s*(?:reactions?|r[eé]actions?|reacciones|reaktionen|reazioni)/i);
    if (n) return parseCount(n[1]);
    return parseCount(s);
  }

  // ---------------------------------------------------------------- matching a target post
  var STOP = { le: 1, la: 1, les: 1, de: 1, des: 1, du: 1, un: 1, une: 1, et: 1, en: 1, the: 1, and: 1, of: 1, to: 1, a: 1, on: 1, sur: 1, pour: 1, par: 1, avec: 1, est: 1, ces: 1, ce: 1, qui: 1, que: 1, peut: 1, parler: 0 };
  function tokens(s) { return uniq(norm(s).replace(/[^\p{L}\p{N}\s]/gu, ' ').split(' ').filter(function (w) { return w.length >= 2 && !STOP[w]; })); }
  function matchScore(post, want) {
    var hay = norm([post.text, post.author, post.authorHeadline].join(' ')).replace(/[^\p{L}\p{N}\s]/gu, ' ');
    var kw = tokens(want.keywords || ''), hits = kw.filter(function (w) { return hay.indexOf(w) >= 0; });
    var authorOk = null;
    if (want.author) { var at = tokens(want.author), an = norm(post.author || '').replace(/[^\p{L}\p{N}\s]/gu, ' '); authorOk = at.length > 0 && at.every(function (w) { return an.indexOf(w) >= 0; }); }
    if (want.authorProfileUrl && post.authorProfileUrl) authorOk = profileUrl(want.authorProfileUrl) === post.authorProfileUrl || authorOk;
    var urnOk = want.urn ? sameTarget(want.urn, post.urn) : null;
    var score = (kw.length ? hits.length / kw.length : 0) * 10 + (authorOk ? 6 : 0) + (urnOk ? 100 : 0);
    return { score: Math.round(score * 10) / 10, keywordHits: hits.length, keywordTotal: kw.length, authorMatch: authorOk, urnMatch: urnOk };
  }

  async function waitFor(fn, timeout, step) {
    var end = Date.now() + timeout * env.delayScale, v;
    for (;;) {
      try { v = fn(); } catch (e) { v = null; }
      if (v) return v;
      if (Date.now() >= end) return null;
      await sleep(step || 300);
    }
  }
  /**
   * Makes LinkedIn load the next comments: the last comment is brought to the bottom of the screen, and every
   * scrolling ancestor is scrolled. Live 15:00: the page scrolls inside <main>, not the window, so scrolling the
   * window loaded nothing (17 + 19 comments read of 218).
   */
  function scrollToLoad(scope) {
    var bl = commentBlocks(scope), last = bl.length ? bl[bl.length - 1].outer : null;
    try { if (last && last.scrollIntoView) last.scrollIntoView({ block: 'end' }); } catch (x) { /* detached */ }
    for (var p = scope && scope.parentElement; p && p !== document.documentElement; p = p.parentElement) {
      if (env.noLayout) break;
      if (p.scrollHeight > p.clientHeight + 30 && /auto|scroll/.test(window.getComputedStyle(p).overflowY)) p.scrollTop += Math.max(300, Math.round(p.clientHeight * 0.9));
    }
    scrollers(scope).forEach(function (el) { el.scrollTop = el.scrollHeight; });
    if (!scope || !scope.isConnected || !commentBlocks(scope).length) scrollers(document.body).forEach(function (el) { el.scrollTop += Math.max(400, Math.round(el.clientHeight * 0.9)); });
    try { var se = document.scrollingElement; if (se) se.scrollTop += Math.round((window.innerHeight || 800) * 0.9); window.scrollBy(0, Math.round((window.innerHeight || 800) * 0.9)); } catch (x) { /* no layout */ }
  }
  function scrollers(root) {
    return (root && root.nodeType === 1 ? [root].concat(qsa(root, '*')) : qsa(root || document, '*')).filter(function (e) {
      if (env.noLayout) return false;
      if (e.scrollHeight <= e.clientHeight + 30) return false;
      var o = window.getComputedStyle(e).overflowY;
      return o === 'auto' || o === 'scroll';
    }).slice(0, 4);
  }
  /** Scrolling blocks around a list (the sheet itself often scrolls, not the list inside it). */
  function scrollParents(e) {
    var out = [];
    if (env.noLayout) return out;
    for (var p = e && e.parentElement; p && p !== document.documentElement && out.length < 3; p = p.parentElement) {
      if (p.scrollHeight > p.clientHeight + 30) { var o = window.getComputedStyle(p).overflowY; if (o === 'auto' || o === 'scroll') out.push(p); }
    }
    return out;
  }
  function scrollMore(root) {
    window.scrollBy(0, Math.round((window.innerHeight || 800) * 1.2));
    scrollers(root).forEach(function (s) { s.scrollTop = s.scrollTop + Math.round(s.clientHeight * 0.9); });
  }

  /** Reads posts on a list page (search results, feed, profile activity), scrolling for more. */
  async function collectPosts(o, progress) {
    o = o || {};
    var limit = Math.max(1, Math.min(60, o.limit || 20)), rounds = o.scrolls == null ? 6 : o.scrolls;
    var st = pageState();
    if (st.signedOut) return { status: 'signed_out', posts: [], diagnostics: { page: st } };
    dismissBlockers();
    await waitFor(function () { if (blockerBoxes().length) dismissBlockers(); return findPosts().posts.length || noResults() || errorPage(); }, o.firstWait || 12000, 400);
    var byKey = {}, order = [], elKey = new WeakMap();
    for (var i = 0; i <= rounds; i++) {
      var f = findPosts();
      f.posts.forEach(function (p) {
        var x = extractPost(p);
        // The same element is the same post, whatever its text shows now (a playing video changes it).
        var key = elKey.get(p.el) || postKey(x);
        if (!byKey[key]) { var twin = order.find(function (k) { return samePost(byKey[k], x); }); if (twin) { key = twin; if (!elKey.has(p.el)) byKey[twin].duplicatesMerged = (byKey[twin].duplicatesMerged || 0) + 1; } }
        elKey.set(p.el, key);
        if (!byKey[key]) { order.push(key); byKey[key] = x; } else if (x.text.length > byKey[key].text.length) byKey[key] = x;
        if (o.mark && !p.el.hasAttribute('data-cmg-post')) p.el.setAttribute('data-cmg-post', key.slice(0, 60));
      });
      if (progress) progress({ posts: order.length });
      if (order.length >= (o.enough || limit) || noResults()) break;
      if (o.stopWhen && order.some(function (k) { return o.stopWhen(byKey[k]); })) break;
      if (i < rounds) { if (blockerBoxes().length) dismissBlockers(); scrollMore(); invalidate(); await waitFor(function () { return countNew(byKey) > 0; }, 1800, 500); }
    }
    var posts = mergePosts(order.map(function (k) { return byKey[k]; }));
    var page = pageState(), status;
    if (posts.length) status = 'ok';
    else if (page.noResults) status = 'no_results';
    else if (page.errorPage) status = 'error_page';
    else if (page.bodyLength < 400) status = 'not_loaded';
    else status = 'extraction_failed';
    var out = { status: status, posts: posts, retrieved: posts.length, diagnostics: { page: page } };
    if (status !== 'ok' || o.diagnose) out.diagnostics.dom = domShape({ strategies: findPosts().strategies });
    return out;
  }
  function countNew(byKey) {
    return findPosts().posts.filter(function (p) { var x = extractPost(p); return !byKey[postKey(x)]; }).length;
  }

  async function searchPosts(o, progress) {
    o = o || {};
    if (/\/search\/results\//.test(location.pathname) && !/\/content\//.test(location.pathname)) ensurePostsFilter();
    var want = { keywords: o.keywords, author: o.author, authorProfileUrl: o.authorProfileUrl, urn: urnFromString(o.postUrl || '') };
    // Stop scrolling as soon as a post matches the author and every keyword: the usual "find this post" case.
    var strong = function (p) { var m = matchScore(p, want); return (want.author || want.authorProfileUrl ? m.authorMatch : true) && (m.keywordTotal ? m.keywordHits === m.keywordTotal : !!(want.author || want.authorProfileUrl)) && !!(want.keywords || want.author || want.authorProfileUrl); };
    var r = await collectPosts({ limit: Math.max(o.limit || 20, 10), scrolls: o.scrolls == null ? 5 : o.scrolls, enough: o.limit || 20, mark: true, stopWhen: o.exhaustive ? null : strong }, progress);
    r.posts.forEach(function (p) { p.match = matchScore(p, want); });
    var kept = r.posts.filter(function (p) { return want.author || want.authorProfileUrl ? p.match.authorMatch : true; });
    kept.sort(function (a, b) { return b.match.score - a.match.score; });
    r.unfiltered = r.posts.length;
    r.posts = kept.slice(0, o.limit || 20);
    r.retrieved = r.posts.length;
    if (r.status === 'ok' && !r.posts.length) { r.status = 'no_matching_post'; r.authorsOnPage = collectAuthors(); }
    r.searchUrl = location.href.slice(0, 300);
    return r;
  }
  function collectAuthors() { return findPosts().posts.map(function (p) { var x = extractPost(p); return x.author ? x.author + (x.authorProfileUrl ? ' <' + x.authorProfileUrl + '>' : '') : ''; }).filter(Boolean).slice(0, 25); }

  /** Selects the "Posts" / "Publications" filter of a search page (a filter pill, never a menu). */
  function ensurePostsFilter() {
    var pill = controls(document).find(function (e) { return /^(posts|publications|beitr[aä]ge|publicaciones|post)$/i.test((ownText(e) || label(e)).trim()) && !isOverflow(e); });
    if (!pill) return 'missing';
    if (attr(pill, 'aria-pressed') === 'true' || attr(pill, 'aria-current') || attr(pill, 'aria-selected') === 'true') return 'already';
    pill.click();
    return 'clicked';
  }
  /** Types a query in LinkedIn's own search bar and submits it (used when the results URL gives nothing). */
  function typeSearch(q) {
    var input = qsa(document, 'input[role=combobox],input[type=search],input[placeholder*="Search" i],input[placeholder*="Recherch" i],input[aria-label*="Search" i],input[aria-label*="Recherch" i]').filter(vis)[0];
    if (!input) return 'missing';
    input.focus();
    var setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(input, q);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    ['keydown', 'keypress', 'keyup'].forEach(function (t) { input.dispatchEvent(new KeyboardEvent(t, { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true })); });
    var form = input.closest('form');
    if (form && form.requestSubmit) try { form.requestSubmit(); } catch (e) { /* LinkedIn handles Enter itself */ }
    return 'submitted';
  }

  // ---------------------------------------------------------------- target post scope
  function openDialogs() { return qsa(document, '[role=dialog],[aria-modal=true],dialog[open]').filter(vis); }
  function isReactionsDialog(d) {
    var h = d.querySelector('h1,h2,h3,[role=heading]');
    return /r[eé]actions?|reacciones|reaktionen|reazioni/i.test(txt(h) + ' ' + label(d)) || qsa(d, '[role=tab]').some(function (t) { return /\d/.test(txt(t) + label(t)) && !!classifyReaction(txt(t) + ' ' + label(t) + ' ' + iconMeta(t)); });
  }
  function commentEditor(root) { return qsa(root, '[contenteditable=true],textarea').filter(vis).find(function (e) { return /comment|r[eé]pon|reply|ajouter/i.test(label(e) + ' ' + attr(e, 'placeholder') + ' ' + attr(e, 'data-placeholder')); }) || null; }
  /**
   * Where the target post lives: a marked post, an open comment panel/sheet (e.g. over search results),
   * the post matching the given URL/keywords/author, or the only post on the page.
   */
  /** The post's comment total in the data LinkedIn sent to the page (HTML or its own answers), near the post id. */
  function dataCommentCount(postUrl) {
    var id = (String(postUrl || location.href).match(/(?:activity|ugcPost|share)(?::|%3A|-)(\d{8,22})/i) || [])[1];
    var texts = [];
    try { texts.push(document.documentElement.innerHTML.slice(0, 5000000)); } catch (e) { /* none */ }
    if (window.__cmgLiTap && window.__cmgLiTap.texts) texts = texts.concat(window.__cmgLiTap.texts);
    var found = [];
    texts.forEach(function (t) {
      var spots = [];
      if (id) { var at = -1; while ((at = t.indexOf(id, at + 1)) >= 0 && spots.length < 40) spots.push(at); }
      spots.forEach(function (p) {
        var w = t.slice(Math.max(0, p - 6000), p + 6000);
        w.replace(/"?(numComments|commentsCount|totalComments)"?\s*[:=]\s*"?(\d{1,7})/g, function (_, k, v) { found.push(parseInt(v, 10)); return _; });
      });
    });
    if (window.__cmgLiTap && window.__cmgLiTap.totals) found = found.concat(window.__cmgLiTap.totals);
    texts.forEach(function (t) { t.replace(/"(\d[\d\s.,\u00a0\u202f]{0,9})\s*(commentaires?|comments?)"/gi, function (_, v) { var n = parseCount(v); if (n != null) found.push(n); return _; }); });
    if (!found.length) return { value: null, candidates: [] };
    var count = {}; found.forEach(function (n) { count[n] = (count[n] || 0) + 1; });
    // The post's total is at least every count seen near it (a thread's "10 comments" is never the post total).
    var best = Math.max.apply(null, Object.keys(count).map(Number));
    return { value: best, candidates: Object.keys(count).slice(0, 8).map(function (k) { return k + '×' + count[k]; }) };
  }
  /**
   * Every counter LinkedIn sent to the page for this post (next to its id): comments, reposts, reactions and the
   * total of each reaction type — for the report, even when the page does not display them.
   */
  function dataCounts(postUrl) {
    var id = (String(postUrl || location.href).match(/(?:activity|ugcPost|share)(?::|%3A|-)(\d{8,22})/i) || [])[1];
    var out = { numComments: null, numShares: null, numLikes: null, reactionTypeCounts: null };
    if (!id) return out;
    var texts = [];
    try { texts.push(document.documentElement.innerHTML.slice(0, 5000000)); } catch (e) { /* none */ }
    if (window.__cmgLiTap && window.__cmgLiTap.texts) texts = texts.concat(window.__cmgLiTap.texts);
    var votes = { numComments: {}, numShares: {}, numLikes: {} }, types = {};
    texts.forEach(function (t) {
      var at = -1, n = 0;
      while ((at = t.indexOf(id, at + 1)) >= 0 && n++ < 40) {
        var w = t.slice(Math.max(0, at - 6000), at + 6000).replace(/&quot;/g, '"');
        w.replace(/"(numComments|numShares|numLikes)"\s*:\s*(\d{1,8})/g, function (_, k, v) { votes[k][v] = (votes[k][v] || 0) + 1; return _; });
        w.replace(/\{[^{}]{0,300}"reactionType"\s*:\s*"([A-Z_]+)"[^{}]{0,300}\}/g, function (o, rt) { var c = o.match(/"count"\s*:\s*(\d{1,8})/); if (c) types[rt] = Math.max(types[rt] || 0, parseInt(c[1], 10)); return o; });
      }
    });
    Object.keys(votes).forEach(function (k) { var ks = Object.keys(votes[k]); if (ks.length) out[k] = Number(ks.sort(function (a, b) { return votes[k][b] - votes[k][a] || b - a; })[0]); });
    var NAMES = { LIKE: 'like', PRAISE: 'celebrate', APPRECIATION: 'support', EMPATHY: 'love', INTEREST: 'insightful', ENTERTAINMENT: 'funny' };
    var rt = {}; Object.keys(types).forEach(function (k) { if (NAMES[k]) rt[NAMES[k]] = types[k]; });
    if (Object.keys(rt).length) out.reactionTypeCounts = rt;
    return out;
  }
  function onPostPageNow() { return /\/(feed\/update|posts)\//.test(location.pathname); }
  function resolveScope(o) {
    o = o || {};
    var want = { keywords: o.keywords, author: o.author, authorProfileUrl: o.authorProfileUrl, urn: urnFromString(o.postUrl || '') };
    var marked = document.querySelector('[data-cmg-target]');
    if (marked && marked.isConnected && vis(marked)) return { scope: marked, how: 'marked' };
    var panels = openDialogs().filter(function (d) { return !isReactionsDialog(d) && (replyButtons(d).length || commentEditor(d) || controls(d).some(function (e) { return actionKind(e) === 'commentCount'; })); });
    if (panels.length) {
      var dp = panels[panels.length - 1];
      var inner = findPosts(dp).posts;
      if (!want.urn || !inner.length || inner.some(function (p) { return sameTarget(urnOf(p.el), want.urn); }) || !urnOf(dp)) return { scope: dp, how: 'open_panel' };
    }
    var posts = findPosts().posts;
    if (!posts.length) return { scope: null, how: 'no_post', candidates: 0 };
    if (want.urn) {
      var byUrn = posts.filter(function (p) { return sameTarget(p.urn || urnOf(p.el), want.urn); });
      byUrn.sort(function (a, b) { return (b.vias.actionBar ? 2 : 0) + (b.actor ? 1 : 0) - (a.vias.actionBar ? 2 : 0) - (a.actor ? 1 : 0) || txt(b.el).length - txt(a.el).length; });
      if (byUrn.length && (byUrn[0].vias.actionBar || byUrn[0].actor || !onPostPageNow())) return { scope: byUrn[0].el, how: 'urn' };
    }
    var onPostPage = onPostPageNow();
    if (posts.length === 1) return { scope: posts[0].el, how: 'single_post' };
    if (want.keywords || want.author || want.authorProfileUrl) {
      var ranked = posts.map(function (p) { return { p: p, m: matchScore(extractPost(p), want) }; }).filter(function (x) { return (want.author || want.authorProfileUrl) ? x.m.authorMatch : x.m.keywordHits > 0; }).sort(function (a, b) { return b.m.score - a.m.score; });
      if (ranked.length > 1) { var top = extractPost(ranked[0].p); ranked = ranked.filter(function (x, i) { return i === 0 || !samePost(top, extractPost(x.p)); }); }
      if (ranked.length === 1 || (ranked.length > 1 && ranked[0].m.score > ranked[1].m.score)) return { scope: ranked[0].p.el, how: 'match' };
      if (ranked.length > 1) return { scope: null, how: 'ambiguous', candidates: ranked.slice(0, 5).map(function (x) { var e = extractPost(x.p); return { author: e.author, text: e.text.slice(0, 140), postUrl: e.postUrl, score: x.m.score }; }) };
    }
    if (onPostPage) return { scope: posts[0].el, how: 'post_page_main' };
    return { scope: null, how: 'ambiguous', candidates: posts.slice(0, 5).map(function (p) { var e = extractPost(p); return { author: e.author, text: e.text.slice(0, 140), postUrl: e.postUrl }; }) };
  }
  function markTarget(o) {
    var s = resolveScope(o);
    qsa(document, '[data-cmg-target]').forEach(function (e) { if (e !== s.scope) e.removeAttribute('data-cmg-target'); });
    if (s.scope) s.scope.setAttribute('data-cmg-target', '1');
    return { marked: !!s.scope, how: s.how, candidates: s.candidates || null, post: s.scope ? extractPost({ el: s.scope, vias: {} }) : null };
  }

  // ---------------------------------------------------------------- comments
  // Load-more controls for comments and replies, in every language LinkedIn uses here. Labels are tested on one
  // line: mobile buttons often spread them over two ("Afficher" / "les réponses"), which no rule matched before.
  var LOAD_MORE_RX = /^(load|show|view|see|display|voir|afficher|charger|mostrar|ver|cargar|exibir|carregar|mostra|carica|visualizza|weitere|mehr|alle|plus de|more|previous|pr[eé]c[eé]dent(e)?s?|autres|other|earlier)\b.{0,40}\b(comments?|commentaires?|replies|reply|r[eé]ponses?|previous|pr[eé]c[eé]dent(e)?s?|suivant(e)?s?|more|plus|comentarios|coment[aá]rios|respuestas|respostas|kommentare|antworten|commenti|risposte|laden|anzeigen)\b|^\d+\s+(more\s+|autres\s+|de plus\s+|weitere\s+|m[aá]s\s+|altre\s+)?(replies|reply|r[eé]ponses?|respuestas?|respostas?|antworten|risposte)\b|^(voir|afficher|view|show|see)\s+(les\s+|all\s+|toutes les\s+)?\d+\s+(r[eé]ponses?|replies|autres?|more|commentaires?|comments?)|^(r[eé]ponses?|replies|commentaires?|comments?)\s+(pr[eé]c[eé]dent(e)?s?|previous|suivant(e)?s?|plus anciens?|older)\b|\b(autres?|others?)\s+(ont|a|have|has)\s+(r[eé]pondu|replied)\b/i;
  /** A control's label on one line (inner text first, then its accessible name). */
  function ctlText(e) { return (ownText(e) || label(e) || '').replace(/\s+/g, ' ').trim(); }
  function isLoadMore(e) { var t = ctlText(e), l = label(e).replace(/\s+/g, ' ').trim(); return t.length < 120 && (LOAD_MORE_RX.test(t) || (!!l && l.length < 120 && LOAD_MORE_RX.test(l))); }
  /** "8 réponses", "View all 8 replies" → 8 (the thread's total); "3 more replies" is a page, not a total. */
  // The whole label must be the count (with at most a "view / voir les" before it): a comment's text that
  // mentions "8 réponses" is not a counter.
  var REPLY_TOTAL_RX = /^(?:[•·|]\s*)?(?:(?:voir|afficher|view|show|see|display|ver|mostrar|exibir|alle|mostra)\s+)?(?:les\s+|all\s+|toutes les\s+|las\s+|todas las\s+|as\s+|tutte le\s+)?(\d[\d\s.,]*)\s+(r[eé]ponses?|replies|reply|respuestas?|respostas?|antworten|risposte)$/i;
  function replyTotalOf(s) {
    s = String(s || '').replace(/\s+/g, ' ').trim();
    if (s.length > 60 || /\b(more|plus|autres?|others?|previous|pr[eé]c[eé]dent|suivant|next|m[aá]s|weitere|altre|mais)\b/i.test(s)) return null;
    var m = s.match(REPLY_TOTAL_RX);
    return m ? parseCount(m[1]) : null;
  }
  /** "Voir 9 autres réponses", "View 3 more replies": replies still to load (a page, not the total) → 9, 3. */
  function replyMoreOf(s) {
    s = String(s || '').replace(/\s+/g, ' ').trim();
    if (s.length > 60 || !/\b(autres?|more|plus|weitere|m[aá]s|altre|outras?|pr[eé]c[eé]dentes?|previous|suppl[eé]mentaires?)\b/i.test(s)) return null;
    var m = s.match(/(\d[\d\s.,]*)\s+(?:autres?\s+|more\s+|de plus\s+|weitere\s+|m[aá]s\s+|altre\s+|outras?\s+|previous\s+)?(?:r[eé]ponses?|replies|reply|respuestas?|respostas?|antworten|risposte)\b/i);
    return m ? parseCount(m[1]) : null;
  }
  /** Lines that are only a counter ("12", "12 réactions", "· 3 réponses"): never part of a comment's text. */
  var COUNTER_LINE_RX = /^(?:[•·|]\s*)*\d[\d\s.,]*\s*[kK]?(?:\s*(?:r[eé]actions?|reactions?|reacciones|reaktionen|reazioni|rea[cç][oõ]es|r[eé]ponses?|replies|reply|respuestas?|antworten|risposte|respostas?|likes?|j.aime|comments?|commentaires?|comentarios?|kommentare?|commenti))?(?:\s*[•·|])*$/i;
  function cleanCommentText(t) {
    // "Suivre" / "Follow" buttons of the card are not text (seen live: every text started with "Suivre").
    return lines(t).filter(function (x) { return !COUNTER_LINE_RX.test(x) && !/^[•·|]+$/.test(x) && !/^(modifi[eé]|edited|bearbeitet|editado|modificato)$/i.test(x) && !/^(\+\s*)?(suivre|follow|seguir|folgen|segui|s.abonner|abonn[eé]e?|following|suivi|se connecter|connect)$/i.test(x); }).join('\n').replace(/\n?(…\s*)?(see more|voir plus|ver m[aá]s|mehr anzeigen)$/i, '').trim();
  }
  /** Text that is empty or nothing but counters: the reader took the wrong element. */
  function counterOnly(t) { return !cleanCommentText(t); }
  function sameCommentId(a, b) {
    var last = function (x) { var m = String(x || '').match(/(\d{8,22})\D*$/); return m ? m[1] : ''; };
    return !!a && !!b && (a === b || (!!last(a) && last(a) === last(b)));
  }
  function nameMatches(name, want) { var w = tokens(want || ''), n = norm(name || ''); return !!w.length && w.every(function (x) { return n.indexOf(x) >= 0; }); }
  /**
   * Controls of a comment card that are not its text: real buttons, and role=button elements that are short
   * action or counter labels. LinkedIn's new layout wraps the comment TEXT itself in a role=button (tap to
   * unfold): seen live, every text came back empty once all role=button elements were set aside.
   */
  function actionBox(e) {
    if (!e || e.nodeType !== 1) return false;
    if (e.tagName === 'BUTTON') return true;
    if (attr(e, 'role') !== 'button') return false;
    var t = (txt(e) || '').replace(/\s+/g, ' ').trim();
    return t.length <= 40 && (!t || COUNTER_LINE_RX.test(t) || ACTION_LINE_RX.test(t) || !!actionKind(e) || isLoadMore(e));
  }
  function actionBoxes(root) { return qsa(root, 'button,[role=button]').filter(actionBox); }
  function commentKey(c) { return c.commentId || norm((c.authorProfileUrl || c.author) + '|' + c.text.slice(0, 200)); }
  var SEE_MORE_RX = /^(…\s*)?(see more|voir plus|plus|more|mehr anzeigen|ver m[aá]s|…more|…plus)$/i;
  function commentAnchors(scope) { return replyButtons(scope).filter(function (r) { return !isChrome(r); }); }
  /** One block per "Reply" control: lowest ancestor holding that control and the author's link above it. */
  function commentBlocks(scope) { scope = scope || document; return cached('blocks', scope, function () { return commentBlocks0(scope); }); }
  function commentBlocks0(scope) {
    var out = [];
    commentAnchors(scope).forEach(function (r) {
      var block = null, actor = null;
      // Replies to this comment come after its own Reply control; an earlier one belongs to another comment.
      var rs = replyButtons(scope);
      for (var p = r.parentElement; p && p !== (scope.parentElement || null); p = p.parentElement) {
        if (rs.some(function (x) { return x !== r && p.contains(x) && before(x, r); })) break;
        var links = qsa(p, PROFILE_LINK).filter(function (l) { return before(l, r); });
        if (links.length) { block = p; actor = links[0]; break; }
      }
      if (!block) { block = r.parentElement; for (var q = block, lv = 0; q && q.parentElement && q.parentElement !== scope && repliesIn(q.parentElement, scope) === 1 && lv < 3; q = q.parentElement, lv++) block = q.parentElement; }
      var outer = block;
      for (var u = block.parentElement, d = 0; u && u !== scope && d < 4 && repliesIn(u, scope) === 1; u = u.parentElement, d++) outer = u;
      out.push({ reply: r, block: block, outer: outer, actor: actor });
    });
    // Legacy layouts without a visible Reply control (read-only threads).
    if (!out.length) qsa(scope, '[class*="comments-comment-item"],[class*="comments-comment-entity"],[data-id*="urn:li:comment"]').forEach(function (b) {
      if (out.some(function (x) { return x.block.contains(b) || b.contains(x.block); })) return;
      out.push({ reply: null, block: b, outer: b, actor: qsa(b, PROFILE_LINK)[0] || null });
    });
    return out;
  }
  function commentIdOf(b) {
    for (var p = b.block, d = 0; p && d < 6; p = p.parentElement, d++) {
      // The attribute value itself is returned when it is the id, so linkedin_reply_comment finds the same element.
      for (var i = 0; i < (p.attributes || []).length; i++) { var at = p.attributes[i], m = at.value.match(/urn(?::|%3A)li(?::|%3A)comment(?::|%3A)\([^)]*\)|urn:li:comment:[\w:(),-]+/i); if (m) return /^(data-id|data-urn|id)$/.test(at.name) ? at.value : m[0]; }
      if (p === b.outer) break;
    }
    return null;
  }
  var COMMENT_TEXT_SEL = '[class*="main-content"],[class*="comment-text"],[class*="comment__text"],[data-testid*="comment-text"],[data-test-id*="comment-text"],[class*="comments-comment-item__main-content"],[dir="ltr"],[dir="auto"]';
  function extractComment(b, scope) {
    // Only what precedes this comment's own action bar belongs to it (nested replies come after).
    var own = function (e) { return !b.reply || before(e, b.reply) || (b.reply.parentElement && b.reply.parentElement.contains(e)); };
    var info = b.actor ? actorInfo(b.actor, b.outer) : { name: '', profileUrl: '', photoUrl: '' };
    var sameLinks = b.actor ? qsa(b.block, PROFILE_LINK).filter(function (a) { return profileUrl(a.href || attr(a, 'href')) === info.profileUrl && own(a); }) : [];
    var nameLink = sameLinks.find(function (a) { return nameLines(a).length; }) || b.actor;
    var headerRoot = nameLink && nameLink.parentElement && nameLink.parentElement !== b.block && !(b.reply && nameLink.parentElement.contains(b.reply)) ? nameLink.parentElement : nameLink;
    var head = headerRoot ? lines(txt(headerRoot)) : [];
    var badgeEls = qsa(b.block, 'span,div,p,li-icon,[aria-label]').filter(function (e) { return (!e.children.length || e.tagName === 'LI-ICON') && own(e); });
    var isPostAuthor = !!info.authorBadge || badgeEls.some(function (e) { return /^(auteur|author|autor|autore|verfasser)$/i.test(txt(e) || label(e)); }) || head.some(function (x) { return /^[•·]?\s*(auteur|author|autor)$/i.test(x); });
    // A counter ("12" in a dir="ltr" span inside the reaction button) is never the text: elements inside a
    // button, or holding the Like / Reply / reaction controls, are set aside, and counter lines are dropped.
    var nested = commentBlocks(scope).filter(function (x) { return x !== b && b.block.contains(x.block); }).map(function (x) { return x.block; });
    var inButton = function (e) { for (var c = e; c && c !== b.block; c = c.parentElement) if (actionBox(c)) return true; return false; };
    var holdsAction = function (e) { return controls(e).some(function (x) { var k = actionKind(x); return k === 'like' || k === 'reply' || k === 'reactionCount'; }); };
    var candidates = qsa(b.block, COMMENT_TEXT_SEL).filter(function (e) { return !(headerRoot && (headerRoot.contains(e) || e.contains(headerRoot))) && !sameLinks.some(function (a) { return a.contains(e) || e.contains(a); }) && !(b.reply && e.contains(b.reply)) && own(e) && !inButton(e) && !holdsAction(e) && !nested.some(function (n) { return n.contains(e); }) && cleanCommentText(txt(e)).length > 0; });
    candidates.sort(function (x, y) { return cleanCommentText(txt(y)).length - cleanCommentText(txt(x)).length; });
    var text = candidates.length ? cleanCommentText(txt(candidates[0])) : '';
    // Mobile cards: name, headline, time, then the text.
    if (!text) text = textAfterTime(b, scope, info);
    if (!text) {
      // Text = what is left of the block once the header, the action bar and nested replies are set aside.
      var avoid = sameLinks.concat(headerRoot ? [headerRoot] : []).concat(b.reply ? [b.reply.parentElement] : []).concat(nested).concat(actionBoxes(b.block));
      var parts = [];
      var walk = function (n) { arr(n.children).forEach(function (ch) { if (avoid.some(function (a) { return a === ch || a.contains(ch); })) return; if (avoid.some(function (a) { return ch.contains(a); })) { walk(ch); return; } if (vis(ch)) parts.push(txt(ch)); }); };
      walk(b.block);
      var skip = {}; head.forEach(function (x) { skip[x] = 1; });
      text = cleanCommentText(lines(parts.join('\n')).filter(function (x) { return !skip[x] && !ACTION_LINE_RX.test(x) && !TIME_RX.test(x) && !BADGE_RX.test(x) && x !== info.name; }).join('\n'));
    }
    text = cleanCommentText(text);
    // The thread's own total ("8 réponses" next to Reply, or on the control that opens the replies).
    var replyCount = null;
    qsa(b.block, 'span,div,p,button,a,[role=button]').forEach(function (e) {
      if (nested.some(function (n) { return n.contains(e); }) || (e.children.length && !/^(BUTTON|A)$/.test(e.tagName) && attr(e, 'role') !== 'button')) return;
      var n = replyTotalOf(ctlText(e)) || replyTotalOf(label(e));
      if (n != null && (replyCount == null || n > replyCount)) replyCount = n;
    });
    if (b.preTime) head = head.concat(b.preTime.filter(function (x) { return head.indexOf(x) < 0 && !COUNTER_LINE_RX.test(x); }));
    var headline = head.filter(function (x) { var y = x.replace(/^[•·]\s*/, ''); return y !== info.name && !BADGE_RX.test(y) && !TIME_RX.test(y) && y.indexOf(info.name) !== 0 && cleanName(y) !== info.name && (!text || text.indexOf(y) < 0); })[0] || '';
    var timeEl = qsa(b.block, 'time').filter(own)[0];
    var time = timeEl ? (attr(timeEl, 'datetime') || txt(timeEl)) : (lines(txt(headerRoot || b.block)).map(function (x) { return x.replace(/^[•·]\s*/, ''); }).find(function (x) { return TIME_RX.test(x); }) || '');
    var reactions = null;
    controls(b.block).concat(qsa(b.block, 'span').filter(function (e) { return !e.children.length; })).forEach(function (e) {
      if (reactions != null || !own(e)) return;
      var k = actionKind(e);
      if (k === 'reactionCount') reactions = reactionTotal(e);
    });
    if (reactions == null && b.reply) {
      // Mobile: a bare number right after the Like control.
      var likeBtn = controls(b.block).find(function (e) { return actionKind(e) === 'like' && own(e); });
      var sib = likeBtn && likeBtn.nextElementSibling;
      if (sib && /^\d+$/.test(txt(sib))) reactions = parseInt(txt(sib), 10);
    }
    return {
      commentId: commentIdOf(b),
      author: info.name || null,
      authorResolved: !!info.name,
      authorProfileUrl: info.profileUrl || null,
      authorPhotoUrl: info.photoUrl || authorPhotoAnywhere(info.profileUrl, info.name) || null,
      authorHeadline: headline.slice(0, 220) || null,
      isPostAuthor: isPostAuthor,
      text: text.slice(0, 4000),
      time: String(time || '').replace(/\s*[•·].*$/, '').trim().slice(0, 80) || null,
      reactionCount: reactions,
      replyCount: replyCount,
    };
  }
  /** Reply depth from nested lists, then indentation; parent = previous comment one level up. */
  function threadComments(blocks, scope) {
    var listDepth = blocks.map(function (b) { var d = 0; for (var p = b.block; p && p !== scope; p = p.parentElement) if (/^(UL|OL)$/.test(p.tagName) || attr(p, 'role') === 'list' || /replies|reply-list|comments-replies/i.test(cls(p))) d++; return d; });
    var depth = listDepth;
    var distinct = uniq(listDepth);
    if (distinct.length < 2 && !env.noLayout) {
      var lefts = blocks.map(function (b) { var img = b.actor && (b.actor.querySelector('img') || b.actor); return Math.round((img || b.block).getBoundingClientRect().left); });
      var base = Math.min.apply(null, lefts.length ? lefts : [0]);
      depth = lefts.map(function (l) { return l - base > 12 ? 1 : 0; });
    }
    var min = Math.min.apply(null, depth.length ? depth : [0]);
    return depth.map(function (d) { return d - min > 0 ? 1 : 0; });
  }
  /**
   * Mobile comment cards: one block (sometimes inside the author link) holding name, headline, time, then
   * the text. The text is what follows the time line, without action bar, counters and nested replies.
   */
  function textAfterTime(b, scope, info) {
    var avoid = (b.reply ? [b.reply.parentElement] : []).concat(commentBlocks(scope).filter(function (x) { return x !== b && b.block.contains(x.block); }).map(function (x) { return x.block; })).concat(actionBoxes(b.block));
    var parts = [];
    // An element holding only inline children (text with a mention or a hashtag link) is read whole.
    var inlineOnly = function (ch) { return !qsa(ch, 'div,p,ul,ol,li,section,article,header,footer,button,[role=button],time').length; };
    var walk = function (n) { arr(n.children).forEach(function (ch) { if (avoid.some(function (a) { return a === ch || a.contains(ch); })) return; if (avoid.some(function (a) { return ch.contains(a); }) || (ch.children.length && !inlineOnly(ch))) { walk(ch); return; } if (vis(ch)) parts.push(txt(ch)); }); };
    walk(b.block);
    var ls = lines(parts.join('\n')).map(function (x) { return x.trim(); }).filter(Boolean);
    var t = -1;
    for (var i = 0; i < ls.length; i++) if (TIME_RX.test(ls[i].replace(/^[•·]\s*/, '')) || /^[•·]?\s*\d+\s*(j|h|min|sem|mois|an|d|w|mo|y)\b/i.test(ls[i])) { t = i; break; }
    if (t < 0) return '';
    b.preTime = ls.slice(0, t);
    return cleanCommentText(ls.slice(t + 1).filter(function (x) { return !ACTION_LINE_RX.test(x) && !BADGE_RX.test(x) && x !== info.name; }).join('\n'));
  }
  /** Shape of a block without its text (tags, roles, a few class names, text lengths): to adapt the reader to a new layout. */
  function skeleton(e, depth) {
    if (!e || e.nodeType !== 1) return '';
    depth = depth || 0;
    if (depth > 9) return '…';
    var tag = e.tagName.toLowerCase(), r = attr(e, 'role'), c = cls(e).split(/\s+/).filter(function (x) { return x && x.length < 30; }).slice(0, 2).join('.');
    var a = tag === 'a' ? '[' + ((attr(e, 'href') || '').match(/\/(in|company|feed|posts|school)\//) || ['', 'x'])[1] + ']' : '';
    var kids = arr(e.children).slice(0, 8).map(function (ch) { return skeleton(ch, depth + 1); }).filter(Boolean);
    var own = arr(e.childNodes).filter(function (n) { return n.nodeType === 3 && n.data.trim(); }).map(function (n) { return n.data.trim().length; });
    return tag + (r ? '[role=' + r + ']' : '') + a + (c ? '.' + c : '') + (own.length ? '"' + own.join(',') + '"' : '') + (kids.length ? '{' + kids.join(' ') + '}' : '');
  }
  function readCommentsNow(scope) {
    var blocks = commentBlocks(scope);
    var depth = threadComments(blocks, scope);
    var out = [], lastTop = null, seen = {};
    blocks.forEach(function (b, i) {
      var c = extractComment(b, scope);
      c.depth = depth[i];
      var key = commentKey(c);
      if (seen[key]) return;
      seen[key] = 1;
      c.key = key;
      if (depth[i] === 0) { lastTop = c; c.parentKey = null; c.parentId = null; c.parentAuthor = null; }
      else { c.parentKey = lastTop ? lastTop.key : null; c.parentId = lastTop ? lastTop.commentId : null; c.parentAuthor = lastTop ? lastTop.author : null; }
      c.isReply = depth[i] > 0;
      out.push(c);
    });
    return out;
  }
  function findCommentOpener(scope) {
    var cs = controls(scope).filter(function (e) { return !inCommentBlock(e, scope); });
    var ranked = cs.map(function (e) {
      var k = actionKind(e), s = 0;
      if (k === 'commentCount') s = 10; else if (k === 'comment') s = 6;
      return { e: e, s: s, k: k };
    }).filter(function (x) { return x.s > 0 && !refusal(x.e, 'open_comments'); }).sort(function (a, b) { return b.s - a.s; });
    return ranked[0] || null;
  }
  /**
   * LinkedIn's default comment order ("Most relevant") hides some comments on big posts ("select Most recent
   * to see them"). The sort dropdown (never a three-dots menu) is switched to "Most recent" first.
   */
  var RELEVANT_RX = /^(les plus pertinents|most relevant|m[aá]s relevantes|relevanteste|mais relevantes|pi[uù] rilevanti|самые релевантные|最相关|関連度の高い順|관련성 높은 순|الأكثر صلة)/i;
  var RECENT_RX = /^(les plus r[ée]cents|most recent|m[aá]s recientes|neueste|mais recentes|pi[uù] recenti|самые новые|最新|新しい順|최신순|الأحدث)/i;
  // The sort dropdown opens a popup like a menu does, but it is named by its visible order ("Most relevant"),
  // never by dots or an overflow icon: only such a control may be opened, nothing else with a popup.
  function isSortControl(e) {
    var name = (ownText(e) || label(e) || '').trim();
    return (RELEVANT_RX.test(name) || RECENT_RX.test(name)) && name.length < 60 && !OVERFLOW_RX.test([label(e), attr(e, 'data-testid'), attr(e, 'data-control-name'), cls(e)].join(' ')) && !/overflow|ellipsis|three-dots|more-horizontal/i.test(iconMeta(e));
  }
  /** Which sort the comment list shows now: 'relevant', 'recent' or null (no sort control: LinkedIn's default is relevant). */
  function currentCommentSort(scope) {
    var near = controls(scope.closest('[role=dialog],[aria-modal=true],dialog[open]') || document.body).filter(function (e) { return vis(e) && isSortControl(e); });
    if (near.some(function (e) { return RELEVANT_RX.test((ownText(e) || label(e)).trim()); })) return 'relevant';
    if (near.some(function (e) { return RECENT_RX.test((ownText(e) || label(e)).trim()); })) return 'recent';
    return null;
  }
  /** Switch the sort menu to "Most recent" (toRecent) or "Most relevant". */
  async function sortComments(scope, toRecent) {
    var FROM = toRecent ? RELEVANT_RX : RECENT_RX, TO = toRecent ? RECENT_RX : RELEVANT_RX, name = toRecent ? 'recent' : 'relevant';
    var near = function () { return controls(scope.closest('[role=dialog],[aria-modal=true],dialog[open]') || document.body).filter(function (e) { return vis(e) && (isSortControl(e) || !isOverflow(e)); }); };
    var cur = near().find(function (e) { return isSortControl(e) && FROM.test((ownText(e) || label(e)).trim()); });
    if (!cur) return near().some(function (e) { return isSortControl(e) && TO.test((ownText(e) || label(e)).trim()); }) ? 'already_' + name : 'no_sort_control';
    clickLog.push({ purpose: 'sort_comments', label: (ownText(cur) || label(cur)).slice(0, 80) });
    try { cur.click(); invalidate(); } catch (x) { return 'refused'; }
    var opt = null;
    await waitFor(function () { opt = qsa(document, '[role=option],[role=menuitem],[role=menuitemradio],li,button,a,div[tabindex]').find(function (e) { return vis(e) && e !== cur && !isOverflow(e) && TO.test((ownText(e) || txt(e)).trim()); }); return !!opt; }, 3000, 200);
    if (!opt) return 'option_missing';
    var before = commentBlocks(scope).length;
    safeClick(clickable(opt), 'sort_comments');
    await waitFor(function () { return commentBlocks(scope).length !== before; }, 4000, 300);
    await sleep(500);
    return name;
  }
  function sortCommentsByRecent(scope) { return sortComments(scope, true); }
  /**
   * Mobile layout: no sort menu, but a note under the list ("Some comments may not appear in Most relevant.
   * To see them, select Most recent.") whose "Most recent" words are the switch. Never a menu.
   */
  var HIDDEN_NOTE_RX = /peuvent ne pas appara[iî]tre|may not appear|pueden no aparecer|m[oö]glicherweise nicht|potrebbero non|podem n[aã]o aparecer/i;
  function noticeRecentLink(scope) {
    var root = (scope && scope.closest && scope.closest('[role=dialog],[aria-modal=true],dialog[open]')) || document.body;
    var cands = qsa(root, 'a,button,[role=button],[role=link],strong,b,span').filter(function (e) {
      if (!vis(e) || isOverflow(e)) return false;
      var t = (ownText(e) || txt(e) || '').trim();
      if (!RECENT_RX.test(t) || t.length > 40) return false;
      var box = e.closest('p,div,section,li') || e.parentElement;
      return !!box && HIDDEN_NOTE_RX.test(txt(box));
    });
    return cands.map(function (e) { return clickable(e); })[0] || null;
  }
  async function sortFromNotice(scope) {
    var link = noticeRecentLink(scope);
    if (!link) return null;
    clickLog.push({ purpose: 'sort_comments', label: 'notice: ' + (ownText(link) || txt(link)).slice(0, 60) });
    var before = commentBlocks(scope).length;
    try { link.click(); invalidate(); } catch (x) { return 'refused'; }
    await waitFor(function () { invalidate(); return commentBlocks(scope).length !== before || !noticeRecentLink(scope); }, 5000, 300);
    await sleep(600);
    return 'recent_from_notice';
  }
  /** Set by the app (window.__cmgLiStop) when the user or the assistant asks to stop and keep what was read. */
  function stopRequested() { return !!window.__cmgLiStop; }
  /**
   * The top-level comment a targeted read is about (by author name or comment id), with the next top-level
   * comment: its replies and their load-more controls sit between the two, nested or not.
   */
  function focusThread(scope, f) {
    if (!f || (!f.author && !f.id)) return null;
    var blocks = commentBlocks(scope), depth = threadComments(blocks, scope), hits = [];
    blocks.forEach(function (b, i) {
      if (depth[i] !== 0) return;
      if (f.id ? sameCommentId(commentIdOf(b), f.id) : (b.actor && nameMatches(actorInfo(b.actor, b.outer).name, f.author))) hits.push(i);
    });
    if (!hits.length) return null;
    var i = hits[0], next = null;
    for (var j = i + 1; j < blocks.length; j++) if (depth[j] === 0) { next = blocks[j]; break; }
    return { b: blocks[i], next: next, matches: hits.length };
  }
  function inThread(e, t) { return (t.b.block.contains(e) || before(t.b.block, e)) && (!t.next || (!t.next.block.contains(e) && before(e, t.next.block))); }
  /** The element holding the comments now: LinkedIn may redraw the list elsewhere or open a reply view. */
  function liveScope(scope) {
    if (scope && scope.isConnected && commentBlocks(scope).length) return scope;
    var d = openDialogs().filter(function (x) { return !isReactionsDialog(x) && commentBlocks(x).length; }).pop();
    if (d) return d;
    if (onPostPageNow()) { var db = commentBlocks(document); if (db.length) { var top = db[0].block; db.forEach(function (b) { top = lca(top, b.block) || top; }); return top; } }
    return scope;
  }
  /** The top-level comment a control belongs to: the last one that starts before it. */
  function topBlockOf(scope, e) {
    var blocks = commentBlocks(scope), depth = threadComments(blocks, scope), top = null;
    blocks.forEach(function (b, i) { if (depth[i] === 0 && (b.block.contains(e) || before(b.block, e))) top = b; });
    return top;
  }
  /** Where load-more controls of this post can be: the scope, or a little above it while no other post is included. */
  function loaderRoot(scope) {
    if (scope === document.body || scope.closest('[role=dialog],[aria-modal=true],dialog[open]')) return scope;
    var posts = findPosts().posts.filter(function (x) { return !commentBlocks(document).some(function (b) { return b.block.contains(x.el); }); }), r = scope;
    for (var p = scope.parentElement, d = 0; p && p !== document.body && d < 3; p = p.parentElement, d++) {
      if (posts.filter(function (x) { return p.contains(x.el) || x.el.contains(p); }).length > 1) break;
      r = p;
    }
    return r;
  }
  /**
   * Load-more labels drawn as plain text with a click handler on a parent (no button, no role): the smallest
   * element carrying the label is clicked (the click reaches the handler).
   */
  function textLoaders(root, known) {
    return qsa(root, 'span,div,p,li').filter(function (e) {
      if (!vis(e) || known.some(function (k) { return k === e || k.contains(e) || e.contains(k); })) return false;
      var t = (txt(e) || '').replace(/\s+/g, ' ').trim();
      if (!t || t.length > 60 || !LOAD_MORE_RX.test(t) || /en premier|first|pertinents|relevant|r[eé]cents|recent/i.test(t)) return false;
      // The smallest one: no child carries the whole label.
      return !arr(e.children).some(function (ch) { return (txt(ch) || '').replace(/\s+/g, ' ').trim() === t; });
    });
  }
  /** Short texts that look like load-more labels around the comments, with how they are drawn: to adapt the reader. */
  function loaderHints(root) {
    var HINT = /r[eé]ponse|repl|respuest|antwort|comment|plus|more|pr[eé]c[eé]d|previous|suivant|voir|afficher|charger|load|show|view/i;
    var out = [], seen = {};
    qsa(root, 'span,div,p,li,a,button,[role=button]').forEach(function (e) {
      if (out.length >= 25 || !vis(e)) return;
      var t = (txt(e) || '').replace(/\s+/g, ' ').trim();
      if ((!t || !HINT.test(t)) && HINT.test(label(e)) && label(e).length <= 50) t = 'aria: ' + label(e).replace(/\s+/g, ' ').trim();
      if (!t || t.length > 56 || !HINT.test(t) || seen[t] || arr(e.children).some(function (ch) { return (txt(ch) || '').replace(/\s+/g, ' ').trim() === t; })) return;
      seen[t] = 1;
      var c = e.closest('button,a,[role=button],[role=link],[tabindex]');
      out.push({ text: t, tag: e.tagName.toLowerCase(), clickable: c ? c.tagName.toLowerCase() + (attr(c, 'role') ? '[' + attr(c, 'role') + ']' : '') + (attr(c, 'tabindex') ? '[tabindex]' : '') : null, loader: LOAD_MORE_RX.test(t) });
    });
    return out;
  }
  async function expandComments(scope, maxRounds, progress, expected, targetId, focus) {
    var done = typeof WeakSet !== 'undefined' ? new WeakSet() : { has: function () { return false; }, add: function () {} };
    var clicks = 0, stable = 0, last = -1, collected = {}, retries = new WeakMap(), extra = 0, declared = {}, atLeast = {}, adopt = {}, traces = [], focusFound = false, focusDone = false;
    var lroot = loaderRoot(scope);
    // Replies loaded where their parent is not (a reply view replacing the list): kept under the parent clicked.
    function capture() {
      invalidate();
      scope = liveScope(scope);
      readCommentsNow(scope).forEach(function (c) {
        var a = adopt[c.key];
        if (a && !c.isReply) { c.isReply = true; c.depth = 1; c.parentKey = a.key; c.parentId = a.id; c.parentAuthor = a.author; c.adoptedParent = true; }
        var old = collected[c.key];
        if (old && old.isReply && !c.isReply) { c.isReply = true; c.depth = 1; c.parentKey = old.parentKey; c.parentId = old.parentId; c.parentAuthor = old.parentAuthor; }
        collected[c.key] = c;
      });
      return Object.keys(collected).length;
    }
    function repliesOf(k) { return Object.keys(collected).filter(function (x) { return collected[x].isReply && collected[x].parentKey === k; }).length; }
    function pageNow() { return { href: location.pathname + (location.search ? '?' + location.search.slice(1, 60) : ''), bodyLength: txt(document.body).length, documentBlocks: commentBlocks(document).length, scopeBlocks: scope.isConnected ? commentBlocks(scope).length : -1, dialogs: openDialogs().length }; }
    // A control saying "8 réponses" gives the thread's total: kept to check the replies read against it.
    function noteDeclared(e) {
      var n = replyTotalOf(ctlText(e)) || replyTotalOf(label(e));
      if (n == null) return;
      var top = topBlockOf(scope, e);
      if (!top) return;
      var k = commentKey(extractComment(top, scope));
      if (!declared[k] || declared[k] < n) declared[k] = n;
    }
    // "Voir 9 autres réponses": the thread has at least the replies shown now plus 9, remembered before the
    // control disappears (seen live: the count was lost and the thread called complete with 1 reply).
    function noteMore(e) {
      var n = replyMoreOf(ctlText(e)) || replyMoreOf(label(e));
      if (n == null) return;
      var top = topBlockOf(scope, e);
      if (!top) return;
      var k = commentKey(extractComment(top, scope)), min = repliesOf(k) + n;
      if (!atLeast[k] || atLeast[k] < min) atLeast[k] = min;
    }
    /** Waits for what a load-more click brings: new comments, then until the list stops growing (MutationObserver + polling). */
    async function settle(clicked) {
      var muts = 0, mo = null;
      try { mo = new MutationObserver(function (l) { muts += l.length; }); mo.observe(document.body, { childList: true, subtree: true }); } catch (x) { /* none */ }
      var fresh = function () { invalidate(); scope = liveScope(scope); return readCommentsNow(scope).some(function (c) { return !collected[c.key]; }); };
      await waitFor(fresh, 12000, 400);
      // Then as long as the page keeps changing, up to 6 s more.
      for (var i = 0, seen = muts; i < 10; i++) { await sleep(600); if (muts === seen) break; seen = muts; }
      try { if (mo) mo.disconnect(); } catch (x) { /* none */ }
      return muts;
    }
    for (var round = 0; round < maxRounds; round++) {
      if (stopRequested()) break;  // "Stop and build the report" on the phone or linkedin_job_stop
      var pool = lroot === scope ? controls(scope) : controls(scope).concat(controls(lroot).filter(function (e) { return !scope.contains(e); }));
      pool = pool.concat(textLoaders(lroot, pool));
      var targets = pool.filter(function (e) {
        if (isOverflow(e)) return false;
        // Never a link to another page: the read would be lost with the page.
        var ln = e.closest && e.closest('a[href]');
        if (ln && !/^(#|javascript:)/i.test(attr(ln, 'href') || '') && ln.href && ln.href.split('#')[0] !== location.href.split('#')[0]) return false;
        var s = ctlText(e), more = isLoadMore(e);
        if (done.has(e) && (!more || (SEE_MORE_RX.test(s) && inCommentBlock(e, scope)) || (retries.get(e) || 0) >= 4)) return false;
        return more || (SEE_MORE_RX.test(s) && inCommentBlock(e, scope));
      });
      var nBefore = capture();
      if (targetId && markReplyTarget(scope, targetId)) break;
      // "See more" only unfolds a text: all of them at once. A "load more / replies" control loads from
      // LinkedIn: one per round, then wait for it (several at once get lost on big posts).
      var loaders = targets.filter(function (e) { return isLoadMore(e) && !(SEE_MORE_RX.test(ctlText(e)) && inCommentBlock(e, scope)); });
      targets.filter(function (e) { return loaders.indexOf(e) < 0; }).forEach(function (e) { done.add(e); safeClick(clickable(e), 'expand_comments'); });
      // Targeted read: once the comment is on the page, only its own thread is expanded.
      var ft = focus ? focusThread(scope, focus) : null;
      if (ft) { focusFound = true; loaders = loaders.filter(function (e) { return inThread(e, ft); }); }
      var clicked = null, ctx = null;
      if (loaders.length) {
        var e = loaders[0]; clicked = e; noteDeclared(e); noteMore(e);
        var topB = topBlockOf(scope, e);
        if (topB) { var tc = extractComment(topB, scope); ctx = { key: commentKey(tc), id: tc.commentId, author: tc.author, block: topB.block, keysBefore: Object.keys(collected), label: ctlText(e).slice(0, 60), before: pageNow() }; }
        done.add(e); retries.set(e,(retries.get(e)||0)+1); if (safeClick(clickable(e), 'expand_comments')) clicks++;
      }
      targets = loaders;
      // A thread still short of what its control announced is not finished: a few more tries (scrolling).
      var short = ft ? (function () { var k = commentKey(extractComment(ft.b, scope)); return atLeast[k] && repliesOf(k) < atLeast[k]; })() : false;
      if (ft && !loaders.length && (!short || stable >= 3)) { focusDone = !short; break; }
      if (!targets.length && expected != null && nBefore >= expected) break;
      if (!targets.length) scrollToLoad(scope);
      var muts = 0;
      if (clicked) muts = await settle(clicked);
      else await waitFor(function () { invalidate(); return readCommentsNow(scope).some(function(c){return !collected[c.key];}); }, 3000, 500);
      // A page of comments requested by the scroll (or a click) can take many seconds (answers of 7 MB seen
      // live): wait for it to arrive and be drawn before deciding anything.
      var TP = window.__cmgLiTap, wasBusy = false;
      var busy = function () { return TP && (TP.pending > 0 || Date.now() - TP.lastDone < 2500); };
      if (busy()) { wasBusy = true; await waitFor(function () { return !busy(); }, 45000, 500); await sleep(1500); }
      var n = capture();
      // The total can arrive with LinkedIn's answers: use it as soon as it is known.
      if (expected == null && TP && TP.totals && TP.totals.length) expected = Math.max.apply(null, TP.totals);
      if (ctx) {
        // New comments read without a parent after a reply control of this comment: its replies.
        var parentGone = !ctx.block.isConnected;
        Object.keys(collected).forEach(function (k) {
          if (ctx.keysBefore.indexOf(k) >= 0 || k === ctx.key) return;
          var c = collected[k];
          if (c.isReply || (c.author === ctx.author && !parentGone)) return;
          if (parentGone) adopt[k] = { key: ctx.key, id: ctx.id, author: ctx.author };
        });
        n = capture();
        if (traces.length < 12) traces.push({ label: ctx.label, before: ctx.before, after: pageNow(), mutations: muts, newComments: Object.keys(collected).length - ctx.keysBefore.length, repliesOfParent: repliesOf(ctx.key), parentStillThere: !parentGone, controlStillThere: !!(clicked && clicked.isConnected) });
      }
      if (targetId && markReplyTarget(scope, targetId)) break;
      // LinkedIn keeps the same "load more" button for every page: only clicks that bring nothing count
      // towards giving up on it.
      if (clicked && n > nBefore) retries.set(clicked, 0);
      if (progress) progress({ stage: 'comments', commentsVisible: n, commentsExpected: expected == null ? null : expected, expandClicks: clicks, beat:round });
      if (n === last && !targets.length && expected != null && n < expected && extra < 3) {
        // Still short of LinkedIn's count with nothing left to click: the comment counter ("67 commentaires")
        // opens the whole list on some layouts, and a bare "Voir plus" under the list loads the next ones.
        var root2 = scope.closest('[role=dialog],[aria-modal=true],dialog[open]') || document.body;
        var ex = controls(root2).filter(function (e) {
          if (!vis(e) || isOverflow(e) || done.has(e)) return false;
          var ln = e.closest && e.closest('a[href]');
          if (ln && !/^(#|javascript:)/i.test(attr(ln, 'href') || '')) return false;
          var t = ctlText(e);
          return /^\d[\d\s.,]*\s+(commentaires?|comments?|comentarios?|kommentare?)$/i.test(t) || (/^(voir plus|see more|show more|afficher plus|mostrar m[aá]s|mehr anzeigen)$/i.test(t) && !inCommentBlock(e, scope) && !(e.closest && e.closest('[class*="update-components-text"],[class*="feed-shared-inline-show-more"]')));
        })[0];
        if (ex) { extra++; done.add(ex); if (safeClick(clickable(ex), 'expand_comments')) { clicks++; stable = 0; last = n; await waitFor(function () { invalidate(); return readCommentsNow(scope).some(function (c) { return !collected[c.key]; }); }, 5000, 500); capture(); continue; } }
      }
      // Without LinkedIn's counter the end cannot be checked: the list (often loaded by scrolling) gets more tries.
      if (n === last && !targets.length && !wasBusy) { if (++stable >= (expected != null && n < expected ? 8 : expected == null ? 8 : 2)) break; } else stable = 0;
      last = n;
    }
    capture();
    return { clicks: clicks, comments: Object.keys(collected).map(function(k){return collected[k];}), declared: declared, atLeast: atLeast, traces: traces, scope: scope, focusFound: focusFound, focusDone: focusDone };
  }

  /** Comments rendered next to the post card instead of inside it: widen while no other post is included. */
  function widenForComments(scope) {
    if (commentBlocks(scope).length) return scope;
    // Posts found inside comments (a comment's own controls) are not other posts.
    var docBlocks = commentBlocks(document);
    var all = findPosts().posts.filter(function (x) { return !docBlocks.some(function (b) { return b.block.contains(x.el); }); });
    // Climb as high as needed (LinkedIn nests the comment list far from the post card), never over a second post.
    for (var p = scope.parentElement; p && p !== document.documentElement; p = p.parentElement) {
      if (all.filter(function (x) { return p.contains(x.el); }).length > 1) break;
      if (commentBlocks(p).length) return p;
    }
    // On a single post's page every comment belongs to that post.
    if (/\/(feed\/update|posts)\//.test(location.pathname) && docBlocks.length) {
      var top = scope;
      docBlocks.forEach(function (b) { top = lca(top, b.block) || top; });
      return top;
    }
    return scope;
  }
  /** Opens the target post's comments (never a menu), expands threads and reads every rendered comment. */
  function markReplyTarget(scope, id) {
    invalidate();
    var seenEl = [];
    var matches = commentBlocks(scope).filter(function(b) { if (!(sameCommentId(commentIdOf(b), id) && b.reply && vis(b.reply)) || seenEl.indexOf(b.reply) >= 0) return false; seenEl.push(b.reply); return true; });
    if (matches.length !== 1) return false;
    qsa(document, '[data-cmg-reply-target],[data-cmg-reply-button]').forEach(function(e){ e.removeAttribute('data-cmg-reply-target'); e.removeAttribute('data-cmg-reply-button'); });
    matches[0].block.setAttribute('data-cmg-reply-target', id);
    // The comment's own Reply control, as the reader recognised it: never a reply of a nested comment.
    clickable(matches[0].reply).setAttribute('data-cmg-reply-button', id);
    return true;
  }
  async function readComments(o, progress) {
    try { installTap(); } catch (e) { /* no tap */ }  // LinkedIn's own answers: comment total, request shapes
    o = o || {};
    var st = pageState();
    if (st.signedOut) return { status: 'signed_out', comments: [], diagnostics: { page: st } };
    await waitFor(function () { return findPosts().posts.length || openDialogs().length; }, o.firstWait || 10000, 400);
    var s = resolveScope(o);
    if (!s.scope) return { status: s.how === 'ambiguous' ? 'ambiguous_post' : 'post_not_found', comments: [], candidates: s.candidates || null, diagnostics: { page: pageState(), dom: domShape() } };
    var scope = s.scope;
    var isDialog = scope.matches('[role=dialog],[aria-modal=true],dialog[open]');
    var post = extractPost({ el: isDialog ? (findPosts(scope).posts[0] || { el: scope }).el : scope, vias: {} });
    // The author is read from the target post's own container; when the caller knows who wrote it, a different
    // name means the wrong post (or a "X commented on this" line) was taken: nothing is read under that name.
    var wantAuthor = o.expectedAuthor || o.author || '';
    post.authorCheck = { expected: wantAuthor || null, found: post.author || null, match: wantAuthor ? nameMatches(post.author, wantAuthor) : null, contextActor: post.contextActor || null };
    if (wantAuthor && !post.authorCheck.match) return { status: 'author_mismatch', post: post, comments: [], complete: false, partial: true, note: 'The post found here is by ' + (post.author || 'an unknown author') + ', not ' + wantAuthor + ': no comment was read. Open the right post (or give its exact link) and try again.', candidates: findPosts().posts.slice(0, 5).map(function (p) { var e = extractPost(p); return { author: e.author, contextActor: e.contextActor || null, text: e.text.slice(0, 140), postUrl: e.postUrl }; }), diagnostics: { page: pageState() } };
    if (post.commentCount == null && onPostPageNow()) {
      // Live: the comment counter is not inside the post card on the mobile post page.
      var CCP = /^(?:[\d\s.,]+[kK]?\s*[•·]\s*)?(\d[\d\s.,]*\s*[kK]?)\s*(?:commentaires?|comments?|comentarios?|coment[aá]rios?|kommentare?|commenti)\b(?:\s*[•·].*)?$/i;
      var hitP = qsa(document, 'span,div,li,p,a,button,[aria-label]').filter(function (e) {
        if (isChrome(e) || inCommentBlock(e, document)) return false;
        var t = (txt(e) || '').replace(/\s+/g, ' ').trim(), l = label(e).replace(/\s+/g, ' ').trim();
        return (t.length < 60 && CCP.test(t)) || (l.length < 60 && CCP.test(l));
      }).sort(function (x, y) { return txt(x).length - txt(y).length; })[0];
      if (hitP) { var mP = (txt(hitP) || '').replace(/\s+/g, ' ').trim().match(CCP) || label(hitP).replace(/\s+/g, ' ').trim().match(CCP); if (mP) post.commentCount = parseCount(mP[1]); }
    }
    var dataCount = null;
    if (post.commentCount == null) {
      dataCount = dataCommentCount(o.postUrl || post.postUrl);
      if (dataCount.value != null) { post.commentCount = dataCount.value; post.commentCountSource = 'page_data'; }
    }
    // Reposts and the total of each reaction type, from LinkedIn's own data (the page may not display them).
    var dc = dataCounts(o.postUrl || post.postUrl);
    if (post.repostCount == null && dc.numShares != null) { post.repostCount = dc.numShares; post.repostCountSource = 'page_data'; }
    if (post.reactionCount == null && dc.numLikes != null) post.reactionCount = dc.numLikes;
    // Live 5 Dec 02:28: the bar [thumb] 5 024 [bubble] 223 [loop] 154 lies outside the element read as the post.
    // From the text node showing the reaction total, anywhere before the comments, the next two bare numbers.
    if ((post.commentCount == null || post.repostCount == null) && post.reactionCount != null) {
      try {
        var NUMB = /^\d[\d\s.,\u00a0\u202f]*[kK]?$/, wk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, null), nd2, seq = [], anchorAt = -1, probe = [];
        while ((nd2 = wk.nextNode()) && seq.length < 4000) {
          var v2 = (nd2.nodeValue || '').trim();
          if (!v2) continue;
          var pe = nd2.parentElement;
          if (pe && pe.closest && pe.closest('script,style,[role=dialog]')) continue;
          seq.push({ n: nd2, v: v2 });
          if (anchorAt < 0 && NUMB.test(v2) && parseCount(v2) === post.reactionCount) anchorAt = seq.length - 1;
          if (anchorAt >= 0 && seq.length - anchorAt > 25) break;
        }
        if (anchorAt >= 0) {
          var nums2 = [];
          for (var si = anchorAt + 1; si < seq.length && si <= anchorAt + 12 && nums2.length < 2; si++) {
            if (NUMB.test(seq[si].v)) nums2.push(parseCount(seq[si].v));
            else if (seq[si].v.length > 30) break;  // a sentence: past the bar
          }
          if (nums2.length >= 1 && post.commentCount == null) { post.commentCount = nums2[0]; post.commentCountSource = 'icon_bar'; }
          if (nums2.length >= 2 && post.repostCount == null) { post.repostCount = nums2[1]; post.repostCountSource = 'icon_bar'; }
        }
        for (var sj = Math.max(0, anchorAt < 0 ? 0 : anchorAt - 3); sj < seq.length && probe.length < 14; sj++) probe.push(seq[sj].v.slice(0, 24));
        post.barProbe = { anchor: anchorAt, after: probe };
      } catch (x) { post.barProbe = { error: String(x && x.message || x).slice(0, 80) }; }
    }
    if (dc.reactionTypeCounts) post.reactionTypeCounts = dc.reactionTypeCounts;
    var focus = o.threadCommentId || o.threadAuthor ? { id: o.threadCommentId || '', author: o.threadAuthor || '' } : null;
    var opened = 'already_open';
    scope = widenForComments(scope);
    // Mobile post pages draw the comments only once the page is scrolled to them; clicking "Commenter" there
    // opens the writing box instead (seen live: 0 comment, page of 1 821 characters). Scroll first.
    var nudge = function () { scrollToLoad(scope); };
    if (!commentBlocks(scope).length && (post.commentCount == null || post.commentCount > 0)) {
      var s0 = s;
      await waitFor(function () { nudge(); invalidate(); scope = widenForComments(s0.scope); return commentBlocks(scope).length; }, onPostPageNow() ? 7000 : 2500, 500);
      if (commentBlocks(scope).length) opened = 'after_scroll';
    }
    if (!commentBlocks(scope).length) {
      var op = findCommentOpener(scope);
      if (op && op.e.tagName === 'A' && op.e.href && op.e.href.split('#')[0] !== location.href.split('#')[0] && !/^javascript:/i.test(op.e.href) && /linkedin\.com/.test(op.e.href)) {
        return { status: 'navigate', url: op.e.href, reason: 'comment_control_is_a_link', post: post };
      }
      if (op && (post.commentCount == null || post.commentCount > 0)) { opened = safeClick(op.e, 'open_comments') ? 'clicked_' + op.k : 'refused'; }
      else opened = op ? 'no_comments_counter_zero' : 'no_comment_control';
      await waitFor(function () {
        var panel = openDialogs().filter(function (d) { return !isReactionsDialog(d) && replyButtons(d).length; }).pop();
        if (panel && !scope.contains(panel)) scope = panel;
        scope = widenForComments(scope);
        if (!commentBlocks(scope).length) nudge();
        return commentBlocks(scope).length || (post.commentCount === 0);
      }, 12000, 400);
      // The writing box opened by "Commenter" is closed again (keyboard down): nothing is ever typed here.
      try { var ae = document.activeElement; if (ae && (ae.isContentEditable || /^(TEXTAREA|INPUT)$/.test(ae.tagName))) ae.blur(); } catch (x) { /* none */ }
    }
    var limit = Math.max(1, Math.min(2000, o.limit || 100));
    // Both sorts: "Most relevant" hides some comments, "Most recent" can stop early on big posts.
    // First the sort shown (LinkedIn's default is "Most relevant"), then the other one; merged by comment.
    var rounds = o.maxRounds || Math.min(600, Math.max(40, Math.ceil((post.commentCount || 0) / 2) + 20));
    var first = currentCommentSort(scope) || 'relevant';
    // The note "select Most recent" means the list is not in "Most recent", whatever a control shows.
    if (first === 'recent' && noticeRecentLink(scope)) first = 'relevant';
    var exp = await expandComments(scope, rounds, progress, post.commentCount, o.targetCommentId, focus);
    if (o.targetCommentId && markReplyTarget(scope, o.targetCommentId)) return {status:'ok', targetFound:true};
    var all = {}; exp.comments.forEach(function (c) { all[c.key] = c; });
    var declared = {}; var addDeclared = function (d) { Object.keys(d || {}).forEach(function (k) { if (!declared[k] || declared[k] < d[k]) declared[k] = d[k]; }); };
    addDeclared(exp.declared);
    var atLeast = {}; var addAtLeast = function (d) { Object.keys(d || {}).forEach(function (k) { if (!atLeast[k] || atLeast[k] < d[k]) atLeast[k] = d[k]; }); };
    addAtLeast(exp.atLeast);
    var traces = (exp.traces || []).slice();
    if (exp.scope && exp.scope.isConnected) scope = exp.scope;
    var passes = [{ sort: first, read: exp.comments.length, added: exp.comments.length }];
    var sorted = first, afterSort = null;
    // A targeted thread read completely in the first sort needs no second pass.
    if ((o.targetCommentId || !(post.commentCount != null && Object.keys(all).length >= post.commentCount)) && !(focus && exp.focusDone) && !stopRequested()) {
      var sw;
      if (first === 'recent') sw = await sortComments(scope, false);
      else {
        sw = await sortComments(scope, true);
        // Mobile: no sort menu, the "Most recent" words of the note at the end of the list are the switch.
        if (!/^recent$/.test(sw)) { var ns = await sortFromNotice(scope); if (ns) sw = ns; }
      }
      if (sw === 'recent' || sw === 'relevant' || sw === 'recent_from_notice') {
        // LinkedIn redraws the list after a sort change: the element read before can be gone (seen live: the
        // "Most recent" pass read 0). The post and its comment list are found again.
        // Live 14:14: still 0 after 8 s — the new list is drawn lazily (scrolling) and may sit outside the old
        // container. On a post page every comment of the page belongs to the post.
        var findList = function () {
          invalidate();
          var r2 = resolveScope(o);
          if (r2.scope) scope = widenForComments(r2.scope);
          if ((!scope.isConnected || !commentBlocks(scope).length) && onPostPageNow()) {
            var db = commentBlocks(document);
            if (db.length) { var top = db[0].block; db.forEach(function (b) { top = lca(top, b.block) || top; }); scope = top; }
          }
          return scope.isConnected && commentBlocks(scope).length;
        };
        if (!scope.isConnected || !commentBlocks(scope).length) await waitFor(function () { if (findList()) return true; scrollToLoad(scope); return false; }, 25000, 600);
        afterSort = { url: location.pathname.slice(0, 120), bodyLength: txt(document.body).length, scopeBlocks: scope.isConnected ? commentBlocks(scope).length : -1, documentBlocks: commentBlocks(document).length, replyControls: replyButtons(document).length, dialogs: openDialogs().length };
        var exp2 = await expandComments(scope, rounds, progress, post.commentCount, o.targetCommentId, focus);
        if (o.targetCommentId && markReplyTarget(scope, o.targetCommentId)) return {status:'ok', targetFound:true};
        addDeclared(exp2.declared); addAtLeast(exp2.atLeast); traces = traces.concat(exp2.traces || []).slice(0, 12);
        var added = 0;
        exp2.comments.forEach(function (c) { if (!all[c.key]) { all[c.key] = c; added++; } });
        exp.clicks = (exp.clicks || 0) + (exp2.clicks || 0);
        passes.push({ sort: sw === 'recent_from_notice' ? 'recent' : sw, read: exp2.comments.length, added: added });
        sorted = 'both';
      } else passes.push({ sort: first === 'recent' ? 'relevant' : 'recent', skipped: sw || 'no_switch' });
    }
    if (post.commentCount == null) { var dcLate = dataCommentCount(o.postUrl || post.postUrl); if (dcLate.value != null) { post.commentCount = dcLate.value; post.commentCountSource = 'linkedin_answer'; dataCount = dcLate; } }
    // LinkedIn's data service: every comment and reply, also when the page is hidden; merged with what the page
    // showed (same comment id), the page's version (with photo) wins.
    var apiC = null;
    try {
      var pidNum = (String(o.postUrl || post.postUrl || location.href).match(/(?:activity|ugcPost|share)(?::|%3A|-)(\d{8,22})/i) || [])[1];
      if (!o.targetCommentId) apiC = await apiReadComments(pidNum, progress);
    } catch (x) { apiC = { used: false, error: String(x && x.message || x).slice(0, 80) }; }
    if (apiC && apiC.used) {
      var byNum = {}; Object.keys(all).forEach(function (k) { var c = all[k], m = String(c.commentId || '').match(/(\d{12,22})\)?$/); if (m) byNum[m[1]] = k; });
      var keyOfNum = {};
      apiC.comments.forEach(function (c) { var m = c.commentId.match(/(\d{12,22})\)$/), num = m && m[1]; if (num && byNum[num]) { keyOfNum[num] = byNum[num]; return; } var k = c.commentId; all[k] = Object.assign({ key: k, depth: c.isReply ? 1 : 0 }, c); if (num) keyOfNum[num] = k; });
      // Parent keys for replies read from the service.
      Object.keys(all).forEach(function (k) { var c = all[k]; if (c.source === 'api' && c.parentId) { var pm = c.parentId.match(/(\d{12,22})\)$/); var pk = pm && keyOfNum[pm[1]]; if (pk) { c.parentKey = pk; c.parentAuthor = all[pk] && all[pk].author || null; } } });
      if (post.commentCount == null && apiC.total != null) { post.commentCount = apiC.total; post.commentCountSource = 'linkedin_api'; }
    }
    var every = Object.keys(all).map(function (k) { return all[k]; });
    // Each thread is checked against its own total ("8 réponses"), not only the post's counter.
    every.forEach(function (c) {
      if (c.isReply) return;
      var d = Math.max(c.replyCount || 0, declared[c.key] || 0);
      c.replyCount = d || c.replyCount || null;
      c.repliesRead = every.filter(function (x) { return x.isReply && x.parentKey === c.key; }).length;
      // At least this many, from a "Voir 9 autres réponses" control (exact total unknown).
      if (atLeast[c.key] && (c.replyCount == null || atLeast[c.key] > c.replyCount)) c.replyCountAtLeast = atLeast[c.key];
    });
    var expected = post.commentCount;
    post.commentSort = sorted;
    post.commentPasses = passes;
    var thread = null;
    if (focus) {
      var tops = every.filter(function (c) { return !c.isReply && (focus.id ? sameCommentId(c.commentId, focus.id) : nameMatches(c.author, focus.author)); });
      if (tops.length) {
        var top = tops[0], reps = every.filter(function (x) { return x.isReply && x.parentKey === top.key; });
        var tClean = [top].concat(reps).every(function (x) { return x.text && !counterOnly(x.text); });
        var need = top.replyCount != null ? top.replyCount : (top.replyCountAtLeast || null);
        thread = { comment: top, replies: reps, declaredReplies: top.replyCount, declaredAtLeast: top.replyCountAtLeast || null, repliesRead: reps.length, otherMatches: tops.length - 1,
          // Never complete without an exact count, nor below what a control announced.
          complete: top.replyCount != null ? reps.length >= top.replyCount && tClean : (need != null && reps.length < need ? false : null),
          note: top.replyCount != null ? (reps.length >= top.replyCount ? (tClean ? 'All ' + top.replyCount + ' replies shown by LinkedIn were read.' : 'Every reply was found but some texts could not be read.') : 'LinkedIn shows ' + top.replyCount + ' replies but only ' + reps.length + ' could be loaded.')
            : need != null ? (reps.length < need ? 'LinkedIn announced at least ' + need + ' replies (a "more replies" control); only ' + reps.length + ' could be loaded.' : reps.length + ' replies read, at least as many as LinkedIn announced; the exact total is not shown.')
            : 'LinkedIn shows no reply count for this comment: ' + reps.length + ' replies read, completeness cannot be checked.' };
      }
    }
    var comments = (thread ? [thread.comment].concat(thread.replies) : every).slice(0, limit);
    // Never "complete" when a count or a text does not add up.
    var badTexts = comments.filter(function (c) { return !c.text || counterOnly(c.text); });
    var openThreads = comments.filter(function (c) { var need = c.replyCount != null ? c.replyCount : c.replyCountAtLeast; return !c.isReply && need != null && c.repliesRead < need; });
    var checks = {
      countMatches: thread ? (thread.declaredReplies != null ? thread.repliesRead >= thread.declaredReplies : (thread.declaredAtLeast != null && thread.repliesRead < thread.declaredAtLeast ? false : null)) : (expected != null ? comments.length >= expected : null),
      textsClean: badTexts.length === 0,
      // A targeted thread is complete only when its count is known and reached (live: true was shown with 1 reply of 10).
      threadsComplete: thread ? thread.complete : openThreads.length === 0,
      authorVerified: post.authorCheck.match !== false && !!post.author,
    };
    var complete = checks.countMatches === true && checks.textsClean && checks.threadsComplete === true && checks.authorVerified;
    var reasons = [];
    if (checks.countMatches === null) reasons.push(thread ? 'no_reply_count_shown' : 'no_comment_counter');
    else if (!checks.countMatches) reasons.push(thread ? 'replies_missing' : 'comments_missing');
    if (!checks.textsClean) reasons.push('texts_missing_or_counters');
    if (checks.threadsComplete === false) reasons.push('threads_with_missing_replies');
    else if (checks.threadsComplete == null) reasons.push('reply_count_unknown');
    if (!checks.authorVerified) reasons.push('author_not_verified');
    var res = {
      readerVersion: VERSION,
      status: focus && !thread ? 'thread_not_found' : (comments.length ? 'ok' : (expected === 0 ? 'no_comments' : (opened === 'no_comment_control' ? 'comment_control_missing' : 'extraction_failed'))),
      post: post,
      postUrl: post.postUrl || (/\/(feed\/update|posts)\//.test(location.pathname) ? location.href.split('?')[0] : null),
      scope: s.how,
      opened: opened,
      comments: focus && !thread ? [] : comments,
      retrieved: focus && !thread ? 0 : comments.length,
      readOnPage: every.length,
      topLevel: comments.filter(function (c) { return !c.isReply; }).length,
      replies: comments.filter(function (c) { return c.isReply; }).length,
      displayedCount: expected,
      complete: focus && !thread ? false : complete,
      partial: !complete,
      checks: checks,
      incompleteReasons: complete ? undefined : reasons,
      incompleteThreads: openThreads.length ? openThreads.slice(0, 20).map(function (c) { return { commentId: c.commentId, author: c.author, declared: c.replyCount, atLeast: c.replyCountAtLeast || undefined, read: c.repliesRead }; }) : undefined,
      clickTraces: traces.length ? traces : undefined,
      badTexts: badTexts.length ? badTexts.slice(0, 20).map(function (c) { return { commentId: c.commentId, author: c.author, text: c.text.slice(0, 60) }; }) : undefined,
      thread: thread || undefined,
      threadCandidates: focus && !thread ? every.filter(function (c) { return !c.isReply; }).slice(0, 40).map(function (c) { return { author: c.author, commentId: c.commentId, replyCount: c.replyCount }; }) : undefined,
      expandClicks: exp.clicks,
      afterSort: afterSort || undefined,
      note: thread ? thread.note : (focus ? 'No top-level comment by ' + (focus.author || focus.id) + ' was found among the ' + every.filter(function (c) { return !c.isReply; }).length + ' read.' : (expected != null && comments.length < expected ? 'LinkedIn shows ' + expected + ' comments but only ' + comments.length + ' could be loaded (hidden, deleted or still collapsed).' : (expected == null ? 'LinkedIn shows no comment counter here: completeness cannot be checked.' : (complete ? 'All comments shown by LinkedIn were read.' : 'Every counted comment was found, but ' + reasons.join(', ') + '.')))),
    };
    // Comments still missing: list the reply / load-more controls left on the page (labels only) so the next
    // fix targets what LinkedIn really shows.
    res.commentSource = apiC && apiC.used ? 'linkedin_api+page' : 'page';
    res.api = { service: apiC ? { used: !!apiC.used, read: apiC.comments ? apiC.comments.length : 0, total: apiC.total, probes: apiC.probes, reason: apiC.reason || apiC.error } : null };
    if (!complete) {
      var TT = window.__cmgLiTap;
      res.api = { service: res.api.service, requests: TT ? TT.seenQ.slice(-30) : [], answers: TT ? TT.bodies.slice(0, 8) : [], commentPages: TT ? TT.pages : 0, pending: TT ? TT.pending : 0, visibility: document.visibilityState, dataCount: dataCount || dataCommentCount(o.postUrl || post.postUrl) };
    }
    if (!complete) res.loaderHints = loaderHints(scope.closest('[role=dialog],[aria-modal=true],dialog[open]') || document.body);
    if (!complete) res.unclickedControls = controls(scope.closest('[role=dialog],[aria-modal=true],dialog[open]') || document.body).filter(function (e) { var t = (ownText(e) || label(e) || '').trim(); return t.length < 60 && /r[eé]ponse|repl|respuesta|antwort|commentaire|comment|more|plus|previous|pr[eé]c[eé]dent/i.test(t) && !/^(r[eé]pondre|reply|responder|antworten|commenter|comment)$/i.test(t) && !isOverflow(e); }).slice(0, 12).map(function (e) { return (ownText(e) || label(e)).trim().slice(0, 60); });
    if (res.status !== 'ok' || o.diagnose) res.diagnostics = { page: pageState(), dom: domShape({ commentBlocks: commentBlocks(scope).length, replyControls: replyButtons(scope).length, documentCommentBlocks: commentBlocks(document).length, postsOnPage: findPosts().posts.length, replySamples: replyButtons(document).slice(0, 3).map(function (r) { var path = []; for (var q = r; q && q !== document.body && path.length < 14; q = q.parentElement) path.push(q.tagName.toLowerCase() + (attr(q, 'role') ? '[' + attr(q, 'role') + ']' : '') + (q === scope ? '*' : '')); return { label: (label(r) || ownText(r)).slice(0, 40), inScope: scope.contains(r), path: path.join('<') }; }) }) };
    else res.diagnostics = { clicks: clickLog.slice(-20) };
    // Comments read without text: keep the shape (no text, no names) of the first block to fix the layout.
    var emptyTexts = badTexts.length;
    if (emptyTexts) { var fb = commentBlocks(scope)[0]; res.diagnostics.emptyTexts = emptyTexts; res.diagnostics.commentLayout = fb ? skeleton(fb.outer).slice(0, 3000) : null; }
    return res;
  }

  // ---------------------------------------------------------------- reactions
  function reactionsRoot(scopeDialog) {
    var ds = openDialogs().filter(function (d) { return d !== scopeDialog && isReactionsDialog(d); });
    if (ds.length) return ds[ds.length - 1];
    if (/\/(reactions|likes)\b|reactors/.test(location.pathname)) return document.querySelector('main') || document.body;
    var loose = openDialogs().filter(function (d) { return d !== scopeDialog && !replyButtons(d).length && qsa(d, 'a[href*="/in/"]').length; });
    if (loose.length) return loose[loose.length - 1];
    return headedSheet(scopeDialog);
  }
  function inFacepile(e) { return !!(e && e.closest && e.closest('[class*="facepile"],[class*="social-details-social-counts"],[class*="social-activity"]')); }
  var SHEET_TITLE_RX = /^(r[eé]actions?|reacciones|reaktionen|reazioni|rea[cç][oõ]es)$/i;
  /**
   * Mobile layouts open the list in a sheet that is not marked as a dialog: a heading reading exactly
   * "Reactions" / "Réactions", then rows of people. The sheet is the smallest block holding that heading
   * and at least two people, outside the post's comments.
   */
  function headedSheet(scopeDialog) {
    var heads = qsa(document, 'h1,h2,h3,h4,[role=heading],header span,header div,div,span').filter(function (e) { return vis(e) && e.children.length <= 2 && SHEET_TITLE_RX.test((ownText(e) || txt(e)).trim()); }).slice(0, 8);
    for (var i = heads.length - 1; i >= 0; i--) {
      // The post's own reactor faces ("social-details-reactors-facepile", a hidden "Réactions" title and a
      // few photos) are not the list: never take them for it.
      if (inFacepile(heads[i])) continue;
      for (var p = heads[i].parentElement, d = 0; p && p !== document.body && d < 12; p = p.parentElement, d++) {
        if (scopeDialog && p.contains(scopeDialog)) break;
        if (inFacepile(p) || findPosts().posts.some(function (x) { return p.contains(x.el) || x.el.contains(p); })) break;
        if (personRows(p).length >= 2 && !replyButtons(p).length) return p;
      }
    }
    return null;
  }
  /** What the reader sees of a reaction list, without any personal data: for diagnosis only. */
  function sheetShape(root) {
    var r = root || document;
    return {
      root: root ? (root.tagName + (attr(root, 'role') ? '[role=' + attr(root, 'role') + ']' : '') + (cls(root) ? '.' + cls(root).split(/\s+/).slice(0, 2).join('.') : '')) : null,
      dialogs: openDialogs().length, nativeDialogs: qsa(document, 'dialog[open]').length,
      titles: qsa(document, 'h1,h2,h3,[role=heading]').filter(vis).map(function (h) { return txt(h).slice(0, 30); }).slice(0, 6),
      profileLinks: qsa(r, PROFILE_LINK).length, profilePhotos: qsa(r, PERSON_PHOTO).length,
      rows: root ? personRows(root).length : null, tabs: qsa(r, '[role=tab]').length, scrollers: root ? scrollers(root).length : null,
    };
  }
  function findReactionCounter(scope) {
    var cs = controls(scope).filter(function (e) { return !inCommentBlock(e, scope); });
    var ranked = cs.map(function (e) {
      var meta = norm([attr(e, 'data-view-name'), attr(e, 'data-testid'), cls(e)].join(' '));
      var s = 0, k = actionKind(e), l = label(e) + ' ' + ownText(e);
      if (k === 'reactionCount') s += 6;
      if (/reaction.?count|social.?counts?__reactions|reactions-count|social-details-social-counts/.test(meta)) s += 10;
      if (qsa(e, 'img,svg,li-icon').some(function (i) { return isReactionIcon(i) || !!classifyReaction(iconMeta(i)); }) && /\d/.test(l)) s += 4;
      if (/\b(and|et|y|und)\s+\d/i.test(l)) s += 2;
      if (k === 'like' || k === 'comment' || k === 'commentCount' || k === 'repostCount' || k === 'reply') s = 0;
      return { e: e, s: s, total: reactionTotal(e), l: l.trim().slice(0, 90) };
    }).filter(function (x) { return x.s >= 4 && !refusal(x.e, 'open_reactions'); }).sort(function (a, b) { return b.s - a.s; });
    if (!ranked.length) return { error: 'missing', candidates: [] };
    var top = ranked.filter(function (x) { return x.s === ranked[0].s; });
    var totals = uniq(top.map(function (x) { return x.total; }));
    if (top.length > 1 && totals.length > 1) return { error: 'ambiguous', candidates: top.slice(0, 6).map(function (x) { return { label: x.l, score: x.s }; }) };
    return { el: top[0].e, total: top[0].total, label: top[0].l };
  }
  function parseTab(t) {
    var s = (ownText(t) + ' ' + label(t)).trim();
    var count = parseCount(ownText(t));
    if (count == null) count = parseCount(label(t));
    var isAll = /^(all|tous|toutes|todos|alle|tutti)\b/i.test(ownText(t).trim() || label(t).trim());
    var type = isAll ? null : classifyReaction(label(t) + ' ' + iconMeta(t) + ' ' + ownText(t));
    return { el: t, label: s.slice(0, 60), count: count, type: type, all: isAll };
  }
  function reactionTabs(root) {
    var tabs = qsa(root, '[role=tab]').filter(vis);
    if (!tabs.length) {
      var list = root.querySelector('[role=tablist]');
      tabs = list ? controls(list) : controls(root).filter(function (b) { var s = ownText(b) + ' ' + label(b); return /\d/.test(s) && (/^(all|tous|todos|alle)\b/i.test(ownText(b)) || !!classifyReaction(label(b) + ' ' + iconMeta(b))) && !qsa(b, 'a[href*="/in/"]').length; });
    }
    return tabs.map(parseTab).filter(function (t) { return t.all || t.type || t.count != null; });
  }
  function personRows(root) {
    var links = qsa(root, PROFILE_LINK).filter(function (a) { return vis(a) && !a.closest('[role=tablist],[role=tab]'); });
    var rows = [], seen = {};
    links.forEach(function (a) {
      var href = profileUrl(a.href || attr(a, 'href'));
      if (!href || seen[href]) return;
      var row = a;
      for (var p = a.parentElement; p && p !== root; p = p.parentElement) {
        var hs = uniq(qsa(p, PROFILE_LINK).map(function (x) { return profileUrl(x.href || attr(x, 'href')); }));
        if (hs.length > 1) break;
        row = p;
      }
      seen[href] = 1;
      rows.push({ row: row, link: a, href: href });
    });
    if (!rows.length) rows = photoRows(root);
    return rows;
  }
  var PERSON_PHOTO = 'img[src*="profile-displayphoto"],img[src*="company-logo"],img[alt*="profil" i],img[alt*="profile" i]';
  /** People shown as tappable rows without a profile link: one row per profile photo, keyed by name. */
  function photoRows(root) {
    var out = [], seen = {};
    qsa(root, PERSON_PHOTO).filter(vis).forEach(function (img) {
      if (img.closest('[role=tablist],[role=tab]')) return;
      var row = img;
      for (var p = img.parentElement; p && p !== root; p = p.parentElement) { if (qsa(p, PERSON_PHOTO).length > 1) break; row = p; }
      var name = cleanName(nameLines(row)[0] || '');
      if (!name || name.length > 80) return;
      var key = 'name:' + norm(name);
      if (seen[key]) return;
      seen[key] = 1;
      out.push({ row: row, link: null, href: key, photo: img });
    });
    return out;
  }
  function readPerson(r, typeHint) {
    var info = r.link ? actorInfo(r.link, r.row) : { name: cleanName(nameLines(r.row)[0] || ''), photoUrl: r.photo ? (r.photo.currentSrc || attr(r.photo, 'src') || '').slice(0, 600) : null };
    var ls = nameLines(r.row).filter(function (x) { return x !== info.name && !(info.name && x.indexOf(info.name) === 0) && cleanName(x) !== info.name; });
    var icon = qsa(r.row, 'img,svg,li-icon,[data-test-icon]').filter(function (i) { return isReactionIcon(i) || (!!classifyReaction(iconMeta(i)) && !/dms\/image|profile-displayphoto/.test(attr(i, 'src'))); });
    var fromIcon = icon.map(function (i) { return classifyReaction(iconMeta(i) + ' ' + label(i)); }).filter(Boolean)[0] || null;
    // One reaction picture per type is enough (the server shows its own): a picture per person made the
    // list megabytes long on big posts and choked the transfer to the app.
    var ICONS = window.__cmgLiIcons = window.__cmgLiIcons || {};
    var iu = null;
    if (fromIcon && !ICONS[fromIcon]) ICONS[fromIcon] = iconUrl(icon[0]);
    if (icon[0]) { var im = icon[0].tagName === 'IMG' ? icon[0] : icon[0].querySelector && icon[0].querySelector('img'); var src = im ? (im.currentSrc || attr(im, 'src')) : ''; if (/^https:\/\/[a-z0-9.-]*licdn\.com\//i.test(src)) iu = src.slice(0, 400); }
    return { name: info.name || null, profileUrl: r.link ? r.href : null, photoUrl: info.photoUrl || null, headline: (ls[0] || '').slice(0, 200) || null, reaction: typeHint || fromIcon, reactionFromIcon: fromIcon, reactionIconUrl: iu };
  }
  /** LinkedIn's own reaction picture: an <img> URL, or the SVG itself as a data URL (no external fetch). */
  function iconUrl(i) {
    if (!i) return null;
    var img = i.tagName === 'IMG' ? i : i.querySelector && i.querySelector('img');
    var src = img ? (img.currentSrc || attr(img, 'src')) : '';
    if (/^https:\/\/[a-z0-9.-]*licdn\.com\//i.test(src)) return src.slice(0, 400);
    var svg = i.tagName && i.tagName.toLowerCase() === 'svg' ? i : i.querySelector && i.querySelector('svg');
    if (svg && svg.outerHTML && svg.outerHTML.length < 6000 && svg.querySelector('path,circle,g')) {
      var x = svg.cloneNode(true);
      if (!x.getAttribute('xmlns')) x.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
      return 'data:image/svg+xml;base64,' + btoa(unescape(encodeURIComponent(x.outerHTML)));
    }
    return null;
  }
  async function collectPeople(root, typeHint, expected, into, progress, diag) {
    var stable = 0, rounds = 0, last = -1, seenHere = {}, t0 = Date.now(), stalls = 0, end = 'rounds', more = null;
    for (; rounds < 3000; rounds++) {
      if (stopRequested()) { end = 'stopped'; break; }
      invalidate();
      personRows(root).forEach(function (r) {
        if (seenHere[r.href] && into[r.href]) return;
        var p = readPerson(r, typeHint);
        seenHere[r.href] = 1;
        var old = into[r.href];
        if (!old) into[r.href] = p;
        else { if (typeHint) old.reaction = typeHint; if (!old.reactionIconUrl && p.reactionIconUrl) old.reactionIconUrl = p.reactionIconUrl; if (!old.photoUrl && p.photoUrl) old.photoUrl = p.photoUrl; if (!old.headline && p.headline) old.headline = p.headline; if (!old.reaction && p.reaction) old.reaction = p.reaction; }
      });
      var n = Object.keys(seenHere).length;
      // "beat" changes every round, so the app sees the reader is alive even while it re-reads people it
      // already knows (a new pass) or waits for LinkedIn, and does not give up on it.
      if (progress) progress({ reactionsRead: Object.keys(into).length, expectedTotal: window.__cmgLiExpected == null ? null : window.__cmgLiExpected, tab: typeHint || 'all', inList: n, beat: rounds }, Object.keys(into).map(function (k) { return into[k]; }));
      if (expected != null && n >= expected) { end = 'reached'; break; }
      more = controls(root).find(function (b) { return /^(show more|load more|afficher plus|voir plus|charger plus|mostrar m[aá]s|mehr anzeigen)/i.test((ownText(b) || label(b)).trim()) && !isOverflow(b); });
      if (more) safeClick(more, 'more_reactions');
      var sc = scrollers(root).concat(scrollParents(root));
      if (sc.length) sc.forEach(function (s) { s.scrollTop += Math.max(100, Math.floor(s.clientHeight * 0.8)); }); else root.scrollTop += Math.max(100, Math.floor(root.clientHeight * 0.8));
      // Mobile sheets and full-page lists load the next people when the last row becomes visible.
      var rws = personRows(root), lastRow = rws.length ? rws[rws.length - 1].row : null;
      if (lastRow && lastRow.scrollIntoView) try { lastRow.scrollIntoView({ block: 'end' }); } catch (e) { /* old engines */ }
      if (root === document.body || root.tagName === 'MAIN' || !sc.length) window.scrollBy(0, Math.round((window.innerHeight || 800)));
      await waitFor(function () { invalidate(); return personRows(root).some(function (r) { return !seenHere[r.href]; }); }, 2200, 300);
      if (n === last) {
        // Big lists load slowly: while far from LinkedIn's count, keep trying longer and nudge the list
        // (small scroll up then down) so the next page is requested again.
        // LinkedIn answers more slowly as the list grows: wait longer after each empty round (up to 9 s).
        var far = expected != null && n < expected * 0.97;
        stalls++;
        if (++stable >= (far ? 8 : 3)) { end = 'stalled'; break; }
        if (far) {
          await sleep(Math.min(700 * stable, 6500));
          (sc.length ? sc : [root]).forEach(function (s) { s.scrollTop = Math.max(0, s.scrollTop - 600); });
          await sleep(500);
          (sc.length ? sc : [root]).forEach(function (s) { s.scrollTop += Math.max(100, Math.floor(s.clientHeight * 0.8)); });
          if (root === document.body || root.tagName === 'MAIN') { window.scrollBy(0, -600); await sleep(300); window.scrollBy(0, 1600); }
          await sleep(1200);
        }
      } else stable = 0;
      last = n;
    }
    if (diag) { diag.end = end; diag.rounds = rounds; diag.stalls = stalls; diag.seconds = Math.round((Date.now() - t0) / 1000); diag.moreButtonLeft = !!(more && vis(more)); }
    return Object.keys(seenHere).length;
  }

  /** Opens the reaction COUNT of the target post (never the Like button) and reads every category. */
  /**
   * Reaction list memory in the LinkedIn page's own storage (this phone only, 6 hours): everyone read is kept
   * as the list is scrolled, across passes and across a new run on the same post, then sent in one result.
   */
  // ---------------------------------------------------------------- fast read (opt-in, off by default)
  /**
   * The LinkedIn page asks its own service for each new piece of the reaction list. When the user turned
   * "fast read" on in the app, the reader notes that request (address and headers, as the page sent it)
   * and asks for the next pieces the same way, with the same piece size, a 2-4 s pause between pieces,
   * a daily cap, and a stop at the first error or check. Nothing is hard-coded: if LinkedIn changes, the
   * reader falls back to reading the page.
   */
  var REACTION_REQ = /voyager\/api\/.*reaction|reactions?.*(start|count)[=:]/i;
  function installTap() {
    var T = window.__cmgLiTap;
    if (T) return T;
    T = window.__cmgLiTap = { reactions: null, fetch: window.fetch && window.fetch.bind(window) };
    T.seen = []; T.seenQ = []; T.bodies = []; T.texts = []; T.pending = 0; T.lastDone = 0; T.pages = 0; T.totals = [];
    // LinkedIn's new pages load comments with server requests (pagers.feed.pagedComments, comments.fetchReplies):
    // the reader waits for them instead of calling the list finished while a page of comments is on its way.
    var COMMENT_REQ = /pagedComments|fetchReplies|comments?[A-Z.]|sdui\.feed\.update\.comments/i;
    T.isComment = function (u) { return COMMENT_REQ.test(String(u || '')); };
    T.start = function (u) { if (T.isComment(u)) T.pending++; };
    T.end = function (u) { if (T.isComment(u)) { T.pending = Math.max(0, T.pending - 1); T.lastDone = Date.now(); if (/pagedComments/i.test(String(u))) T.pages++; } };
    var API_HINT = /comment|social|graphql|feed\/updates|reaction|updatesV2|voyagerFeed/i;
    // What LinkedIn answered to its own comment / social requests: counters and the shape of the data.
    T.note = function (url, text) {
      try {
        if (!text || typeof text !== 'string' || T.bodies.length >= 14) return;
        var nc = []; text.replace(/"(numComments|commentsCount|totalComments|numCommentsAndReplies)"\s*:\s*(\d+)/g, function (_, k, v) { if (nc.length < 6) nc.push(k + '=' + v); return _; });
        // A whole string "221 commentaires" (accessibility text of the counter) in LinkedIn's answer.
        text.replace(/"(\d[\d\s.,\u00a0\u202f]{0,9})\s*(commentaires?|comments?|comentarios?|kommentare?|commenti)"/gi, function (_, v) { var n = parseCount(v); if (n != null && T.totals.length < 20) T.totals.push(n); if (nc.length < 6) nc.push('text=' + v.trim()); return _; });
        var types = {}; text.replace(/"\$type"\s*:\s*"([^"]{3,120})"/g, function (_, t) { var k = t.split('.').slice(-1)[0]; types[k] = (types[k] || 0) + 1; return _; });
        T.bodies.push({ u: String(url).replace(/^https:\/\/www\.linkedin\.com/, '').slice(0, 220), n: text.length, counters: nc, types: Object.keys(types).sort(function (a, b) { return types[b] - types[a]; }).slice(0, 10).map(function (k) { return k + ':' + types[k]; }) });
        // A copy, never a slice: a slice keeps LinkedIn's whole answer (up to 7.5 MB) in memory; six of them
        // with the page itself were too much for the phone (live 4 Dec 23:35: the page crashed, the app closed).
        if (T.texts.length < 3) T.texts.push(JSON.parse(JSON.stringify(text.slice(0, 200000))));
      } catch (e) { /* never break the page */ }
    };
    var keep = function (url, method, headers, body) {
      try { if (API_HINT.test(url) && T.seenQ.length < 60) { var q = String(method || 'GET').toUpperCase() + ' ' + String(url).replace(/^https:\/\/www\.linkedin\.com/, '').slice(0, 240); if (T.seenQ.indexOf(q) < 0) T.seenQ.push(q); } } catch (e) { /* ignore */ }
      try { var pth = new URL(url, location.href); if (/linkedin\.com$/.test(pth.hostname)) { var k = String(method || 'GET').toUpperCase() + ' ' + pth.pathname.slice(0, 120); if (T.seen.indexOf(k) < 0) { T.seen.push(k); if (T.seen.length > 40) T.seen.shift(); } } } catch (e) { /* ignore */ }
      if (!url || !REACTION_REQ.test(url) || !/[?&(,]start[=:]\d+/.test(url) || !/[?&(,]count[=:]\d+/.test(url)) return;
      if (String(method || 'GET').toUpperCase() !== 'GET') return;
      var abs = url; try { abs = new URL(url, location.href).href; } catch (e) { /* keep */ }
      if (!/^https:\/\/([a-z0-9-]+\.)?linkedin\.com\//i.test(abs)) return;
      T.reactions = { url: abs, headers: headers || {}, body: body || null, at: Date.now() };
    };
    if (T.fetch) {
      window.fetch = function (input, init) {
        try {
          var url = typeof input === 'string' ? input : (input && input.url) || '';
          var h = {}, src = (init && init.headers) || (input && input.headers);
          if (src && typeof src.forEach === 'function') src.forEach(function (v, k) { h[k] = v; }); else if (src) Object.keys(src).forEach(function (k) { h[k] = src[k]; });
          keep(url, (init && init.method) || (input && input.method), h);
        } catch (e) { /* never break the page */ }
        var u0 = '';
        try { u0 = typeof input === 'string' ? input : (input && input.url) || ''; T.start(u0); } catch (e) { /* ignore */ }
        var pr = T.fetch.apply(window, arguments);
        try {
          pr.then(function (r) {
            if (!API_HINT.test(u0)) { T.end(u0); return; }
            try { r.clone().text().then(function (t) { T.note(u0, t); T.end(u0); }, function () { T.end(u0); }); } catch (e) { T.end(u0); }
          }, function () { T.end(u0); });
        } catch (e) { /* ignore */ }
        return pr;
      };
    }
    var X = window.XMLHttpRequest && window.XMLHttpRequest.prototype;
    if (X && !X.__cmgTap) {
      var open = X.open, setH = X.setRequestHeader, send = X.send;
      X.open = function (m, u) { this.__cmg = { m: m, u: u, h: {} }; return open.apply(this, arguments); };
      X.setRequestHeader = function (k, v) { if (this.__cmg) this.__cmg.h[k] = v; return setH.apply(this, arguments); };
      X.send = function () {
        try {
          if (this.__cmg) {
            keep(this.__cmg.u, this.__cmg.m, this.__cmg.h);
            var self = this, u1 = String(this.__cmg.u || '');
            T.start(u1);
            this.addEventListener('loadend', function () { try { if (API_HINT.test(u1) && (!self.responseType || self.responseType === 'text')) T.note(u1, self.responseText); } catch (e) { /* ignore */ } T.end(u1); });
          }
        } catch (e) { /* page first */ }
        return send.apply(this, arguments);
      };
      X.__cmgTap = true;
    }
    return T;
  }
  function apiText(x) { return typeof x === 'string' ? x : (x && typeof x.text === 'string' ? x.text : null); }
  function apiPhoto(o) {
    var best = null;
    (function walk(n, d) {
      if (!n || typeof n !== 'object' || d > 8 || best) return;
      if (typeof n.rootUrl === 'string' && Array.isArray(n.artifacts) && n.artifacts.length) {
        var a = n.artifacts.slice().sort(function (x, y) { return Math.abs((x.width || 0) - 200) - Math.abs((y.width || 0) - 200); })[0];
        if (a && a.fileIdentifyingUrlPathSegment) best = n.rootUrl + a.fileIdentifyingUrlPathSegment;
        return;
      }
      Object.keys(n).forEach(function (k) { walk(n[k], d + 1); });
    })(o, 0);
    return best && /^https:\/\/media\.licdn\.com\//.test(best) ? best : null;
  }
  /** People of one answer of LinkedIn's reaction service (both its older and newer shapes). */
  function apiPeople(json) {
    var all = [], byUrn = {};
    (function walk(n, d) {
      if (!n || typeof n !== 'object' || d > 12) return;
      if (Array.isArray(n)) { n.forEach(function (x) { walk(x, d + 1); }); return; }
      all.push(n);
      if (typeof n.entityUrn === 'string') byUrn[n.entityUrn] = n;
      Object.keys(n).forEach(function (k) { if (n[k] && typeof n[k] === 'object') walk(n[k], d + 1); });
    })(json, 0);
    var out = [];
    all.forEach(function (o) {
      if (typeof o.reactionType !== 'string') return;
      var type = classifyReaction(o.reactionType.toLowerCase()) || null;
      var lk = o.reactorLockup, p = null;
      if (lk && typeof lk === 'object') {
        p = { name: apiText(lk.title), headline: apiText(lk.subtitle), profileUrl: lk.navigationUrl || null, photoUrl: apiPhoto(lk.image) };
      } else {
        var a = o.actor || o['*actor'] || o.actorUrn || o.reactor || o['*reactor'];
        if (typeof a === 'string') a = byUrn[a];
        if (a && typeof a === 'object') {
          var mini = a.miniProfile || a['*miniProfile'] && byUrn[a['*miniProfile']] || a;
          var nm = [mini.firstName, mini.lastName].filter(Boolean).join(' ') || apiText(mini.name) || null;
          var pid = mini.publicIdentifier;
          p = { name: nm, headline: mini.occupation || apiText(mini.headline) || null, profileUrl: pid ? 'https://www.linkedin.com/in/' + pid + '/' : (mini.url || null), photoUrl: apiPhoto(mini.picture || mini.profilePicture || mini.logo) };
        }
      }
      if (!p || !p.profileUrl || !p.name) return;
      var u = profileUrl(p.profileUrl) || p.profileUrl;
      out.push({ name: p.name.slice(0, 120), profileUrl: u, photoUrl: p.photoUrl, headline: p.headline ? String(p.headline).slice(0, 200) : null, reaction: type, reactionFromIcon: type, reactionIconUrl: null, fromApi: true });
    });
    return out;
  }

  // ---------------------------------------------------------------- comments through LinkedIn's data service
  /**
   * The comment list straight from LinkedIn's data service (the one the reaction fast read already uses), page by
   * page. It works while the page is hidden: live, the app was in the background (visibility "hidden") and LinkedIn's
   * page loaded no further comment (its next pages only come when the end of the list is on screen).
   * Several known addresses are tried; what each answers is kept in the diagnostics.
   */
  function apiText(v) {
    if (v == null) return '';
    if (typeof v === 'string') return v;
    if (typeof v === 'object') return apiText(v.text != null ? v.text : (v.values && v.values[0] ? v.values[0].value : (v.attributedText || v.accessibilityText || '')));
    return '';
  }
  function apiCommentsOf(json, postId) {
    var inc = (json && (json.included || (json.data && json.data.included))) || [];
    var byUrn = {};
    inc.forEach(function (o) { if (o && (o.entityUrn || o.urn || o.$id)) byUrn[o.entityUrn || o.urn || o.$id] = o; });
    var out = [], total = null, seen = {};
    var walk = function (o, depth) {
      if (!o || typeof o !== 'object' || depth > 8) return;
      if (Array.isArray(o)) { o.forEach(function (x) { walk(x, depth + 1); }); return; }
      var t = String(o.$type || '');
      ['numComments', 'totalComments'].forEach(function (k) { if (typeof o[k] === 'number' && (total == null || o[k] > total)) total = o[k]; });
      if (/Comment$/.test(t) || (o.commentary && (o.commenter || o.commenterForDashConversion))) {
        var text = apiText(o.commentary) || apiText(o.commentV2) || apiText(o.comment);
        var who = o.commenter || o.commenterForDashConversion || {};
        if (typeof who === 'string') who = byUrn[who] || {};
        var name = apiText(who.title) || apiText(who.name), url = who.navigationUrl || (who.actor && who.actor.navigationUrl) || '';
        var mini = who.miniProfile || (who['*miniProfile'] && byUrn[who['*miniProfile']]) || (o['*commenter'] && byUrn[o['*commenter']]);
        if ((!name || !url) && mini) { name = name || ((mini.firstName || '') + ' ' + (mini.lastName || '')).trim(); if (!url && mini.publicIdentifier) url = 'https://www.linkedin.com/in/' + mini.publicIdentifier + '/'; }
        var urn = String(o.entityUrn || o.urn || '');
        var ids = urn.match(/(\d{12,22})/g) || [];
        var own = ids.filter(function (x) { return x !== postId; });
        // The comment's own id comes first in its urn; a reply's urn may also hold its parent's id after it.
        var cid = own.length ? own[0] : null;
        var parentUrn = String(o.parentCommentUrn || o['*parentComment'] || o.parentComment || '');
        var pid = (parentUrn.match(/(\d{12,22})/g) || []).filter(function (x) { return x !== postId; }).pop() || (own.length > 1 ? own[1] : null);
        if (text && cid && name && !seen[cid] && (seen[cid] = 1)) out.push({
          commentId: 'urn:li:comment:(activity:' + postId + ',' + cid + ')',
          parentId: pid ? 'urn:li:comment:(activity:' + postId + ',' + pid + ')' : null,
          author: cleanName(name), authorProfileUrl: url ? profileUrl(url) : null,
          authorHeadline: apiText(who.subtitle) || (mini && mini.occupation) || null,
          text: text, isReply: !!pid, source: 'api',
        });
      }
      Object.keys(o).forEach(function (k) { if (o[k] && typeof o[k] === 'object') walk(o[k], depth + 1); });
    };
    walk(json, 0);
    return { comments: out, total: total };
  }
  async function apiReadComments(postId, progress) {
    var probes = [], got = {}, total = null;
    if (!postId) return { used: false, probes: probes };
    var T = window.__cmgLiTap, F = (T && T.fetch) || window.fetch.bind(window);
    var csrf = (document.cookie.match(/JSESSIONID="?([^";]+)/) || [])[1];
    if (!csrf) return { used: false, reason: 'no_session', probes: probes };
    var H = { 'csrf-token': csrf, accept: 'application/vnd.linkedin.normalized+json+2.1', 'x-restli-protocol-version': '2.0.0' };
    var act = 'urn:li:activity:' + postId, e = encodeURIComponent;
    var bases = [
      '/voyager/api/feed/comments?count=50&q=comments&sortOrder=REVERSE_CHRONOLOGICAL&updateId=activity:' + postId + '&start=',
      '/voyager/api/voyagerSocialDashComments?count=50&numReplies=10&q=comments&sortOrder=REVERSE_CHRONOLOGICAL&socialDetailUrn=' + e('urn:li:fsd_socialDetail:(' + act + ',' + act + ',urn:li:highlightedReply:-)') + '&start=',
      '/voyager/api/voyagerSocialDashComments?count=50&numReplies=10&q=comments&sortOrder=REVERSE_CHRONOLOGICAL&updateUrn=' + e('urn:li:fsd_update:(' + act + ',MAIN_FEED,EMPTY,DEFAULT,false)') + '&start=',
    ];
    var get = async function (u) {
      try {
        var r = await Promise.race([F(u, { method: 'GET', headers: H, credentials: 'include' }), sleep(20000).then(function () { throw new Error('timeout'); })]);
        var ct = (r.headers && r.headers.get && r.headers.get('content-type')) || '';
        var body = r.ok && /json/i.test(ct) ? await r.json() : null;
        var err = !r.ok ? (await r.text().catch(function () { return ''; })).slice(0, 200) : '';
        return { status: r.status, json: body, err: err };
      } catch (x) { return { status: 0, json: null, err: String(x && x.message || x).slice(0, 80) }; }
    };
    for (var b = 0; b < bases.length; b++) {
      var first = await get(bases[b] + '0');
      var parsed = first.json ? apiCommentsOf(first.json, postId) : { comments: [], total: null };
      var types = {};
      ((first.json && (first.json.included || (first.json.data && first.json.data.included))) || []).slice(0, 400).forEach(function (x) { var k = String(x && x.$type || '').split('.').slice(-1)[0]; if (k) types[k] = (types[k] || 0) + 1; });
      probes.push({ url: bases[b].split('?')[0], status: first.status, read: parsed.comments.length, total: parsed.total, types: Object.keys(types).slice(0, 8), error: first.err || undefined });
      if (!parsed.comments.length) continue;
      if (parsed.total != null) total = parsed.total;
      parsed.comments.forEach(function (c) { got[c.commentId] = c; });
      // Next pages (50 at a time), 2–4 s apart, until LinkedIn has nothing more or the total is reached.
      for (var start = 50, pages = 1; pages < 40; start += 50, pages++) {
        if (stopRequested() || (total != null && Object.keys(got).length >= total)) break;
        await sleep(2000 + Math.floor(Math.random() * 2000));
        var nx = await get(bases[b] + start);
        var pp = nx.json ? apiCommentsOf(nx.json, postId) : { comments: [] };
        var fresh = pp.comments.filter(function (c) { return !got[c.commentId]; });
        fresh.forEach(function (c) { got[c.commentId] = c; });
        if (progress) progress({ stage: 'comments_api', commentsVisible: Object.keys(got).length, commentsExpected: total, beat: pages });
        if (!fresh.length) break;
      }
      break;
    }
    var list = Object.keys(got).map(function (k) { return got[k]; });
    return { used: list.length > 0, comments: list, total: total, probes: probes };
  }

  function apiDay() {
    var d = new Date().toISOString().slice(0, 10), v = null;
    try { v = JSON.parse(localStorage.getItem('cmgLiApiDay') || 'null'); } catch (e) { /* off */ }
    return v && v.d === d ? v : { d: d, posts: 0, people: 0 };
  }
  function apiDaySave(v) { try { localStorage.setItem('cmgLiApiDay', JSON.stringify(v)); } catch (e) { /* off */ } }
  var API_LIMITS = { postsPerDay: 6, peoplePerDay: 8000 };
  /** Asks for the next pieces of the reaction list the way the page did. Returns what happened. */
  /** LinkedIn's reaction-list addresses for this post (the post's activity and ugcPost ids), first page of 10. */
  function reactionProbes(o) {
    var ids = [];
    var add = function (u) { if (u && ids.indexOf(u) < 0) ids.push(u); };
    var m = String(o.postUrl || location.href).match(/urn(?::|%3A)li(?::|%3A)(activity|ugcPost|share)(?::|%3A)(\d{10,})/i);
    if (m) add('urn:li:' + m[1] + ':' + m[2]);
    // The ugcPost id shows in the comment ids of the page: urn:li:comment:(ugcPost:123,456).
    var html = document.body ? document.body.innerHTML.slice(0, 3000000) : '';
    var u = html.match(/(?:urn:li:|\()ugcPost:(\d{10,})/);
    if (u) add('urn:li:ugcPost:' + u[1]);
    if (!ids.length) return [];
    var out = [];
    ids.forEach(function (urn) {
      var e = encodeURIComponent(urn);
      out.push('https://www.linkedin.com/voyager/api/voyagerSocialDashReactions?decorationId=com.linkedin.voyager.dash.deco.social.ReactionsByTypeWithProfileActions-13&count=10&q=reactionType&start=0&threadUrn=' + e);
      out.push('https://www.linkedin.com/voyager/api/feed/reactions?count=10&q=reactionType&start=0&threadUrn=' + e);
    });
    return out.slice(0, 6);
  }
  async function apiReadReactions(people, expected, progress) {
    var T = window.__cmgLiTap, req = T && T.reactions;
    if (!req) return { used: false, reason: 'no_request_seen' };
    var c = req.url.match(/[?&(,]count[=:](\d+)/), st = req.url.match(/[?&(,]start[=:](\d+)/);
    var count = c ? parseInt(c[1], 10) : 0;
    if (!count || !st || count > 100) return { used: false, reason: 'no_paging' };
    var day = apiDay();
    if (day.posts >= API_LIMITS.postsPerDay || day.people >= API_LIMITS.peoplePerDay) return { used: false, reason: 'daily_cap', day: day };
    day.posts++; apiDaySave(day);
    var headers = {}; Object.keys(req.headers || {}).forEach(function (k) { headers[k] = req.headers[k]; });
    if (!Object.keys(headers).some(function (k) { return /^csrf-token$/i.test(k); })) { var js = (document.cookie.match(/JSESSIONID="?([^";]+)/) || [])[1]; if (js) headers['csrf-token'] = js; }
    var start = 0, pages = 0, empty = 0, added = 0, reason = 'end', t0 = Date.now();
    while (pages < 300) {
      if (stopRequested()) { reason = 'stopped'; break; }
      if (expected != null && start >= expected + count) break;
      var url = req.url.replace(/([?&(,]start[=:])\d+/, '$1' + start);
      var json = null, fail = null;
      // A request that never answers must not hold the reader: 20 s at most, one more try, then page reading.
      for (var attempt = 0; attempt < 2 && json == null; attempt++) {
        fail = null;
        try {
          var ac = typeof AbortController !== 'undefined' ? new AbortController() : null;
          var timer = setTimeout(function () { if (ac) ac.abort(); }, 20000);
          var res = await Promise.race([
            T.fetch(url, { method: 'GET', headers: headers, credentials: 'include', signal: ac ? ac.signal : undefined }),
            sleep(21000).then(function () { throw new Error('timeout'); }),
          ]);
          clearTimeout(timer);
          if (!res.ok) { fail = 'http_' + res.status; break; }
          var ct = (res.headers && res.headers.get && res.headers.get('content-type')) || '';
          if (ct && !/json/i.test(ct)) { fail = 'not_json'; break; }
          json = await Promise.race([res.json(), sleep(15000).then(function () { throw new Error('timeout'); })]);
        } catch (e) { fail = /timeout|abort/i.test(String(e && (e.name + e.message))) ? 'timeout' : 'network'; if (attempt === 0) await sleep(3000); }
      }
      if (json == null) { reason = fail || 'network'; break; }
      var got = apiPeople(json), fresh = 0;
      got.forEach(function (p) { var k = p.profileUrl; if (!people[k]) { people[k] = p; fresh++; } else { var old = people[k]; ['photoUrl', 'headline', 'reaction', 'name'].forEach(function (f) { if (!old[f] && p[f]) old[f] = p[f]; }); } });
      added += fresh; pages++;
      day.people += fresh; apiDaySave(day);
      if (progress) progress({ stage: 'reaction_fast', reactionsRead: Object.keys(people).length, expectedTotal: expected, page: pages, beat: pages }, Object.keys(people).map(function (k) { return people[k]; }));
      if (!got.length) { if (++empty >= 2) { reason = 'no_more'; break; } } else empty = 0;
      if (day.people >= API_LIMITS.peoplePerDay) { reason = 'daily_cap'; break; }
      start += count;
      await sleep(2000 + Math.floor(Math.random() * 2000));
    }
    return { used: true, reason: reason, pages: pages, added: added, pieceSize: count, seconds: Math.round((Date.now() - t0) / 1000) };
  }
  function memKey(o) { var m = String((o && o.postUrl) || location.href).match(/(activity|ugcPost|share)[:-](\d{8,22})/i); return m ? 'cmgLiPeople:' + m[2] : null; }
  function memLoad(k) { try { var v = JSON.parse(localStorage.getItem(k) || 'null'); if (v && Date.now() - v.t < 6 * 3600e3 && v.p) return v.p; } catch (e) { /* storage off */ } return {}; }
  function memSave(k, people) {
    var slim = {};
    Object.keys(people).forEach(function (u) { slim[u] = slimPerson(people[u]); });
    try { localStorage.setItem(k, JSON.stringify({ t: Date.now(), p: slim })); } catch (e) { /* full or off */ }
  }
  function slimPerson(x) { var o = {}; ['name', 'profileUrl', 'headline', 'reaction', 'photoUrl'].forEach(function (f) { if (x && x[f] != null) o[f] = x[f]; }); return o; }
  function personKey(x) { var u = String((x && x.profileUrl) || '').split(/[?#]/)[0].replace(/\/+$/, '').toLowerCase(); return u || ('name:' + String((x && x.name) || '').trim().toLowerCase()); }
  /**
   * Progress of a run, kept small: people go into a queue that the app drains a few hundred at a time
   * (each one once, again only when a field was learned later), never the whole list at every check.
   */
  function runProgress(v, p, snap) {
    if (!v || v.done) return;
    v.partial = p;
    if (!snap) return;
    var rx = snap.reactions;
    if (rx && Array.isArray(rx.people)) {
      v.seen = v.seen || {}; v.q = v.q || []; v.count = v.count || 0;
      rx.people.forEach(function (x) {
        var k = personKey(x);
        if (k === 'name:') return;
        var sl = slimPerson(x), sig = [sl.reaction || '', sl.headline ? 1 : 0, sl.photoUrl ? 1 : 0].join('|');
        if (v.seen[k] === sig) return;
        if (v.seen[k] == null) v.count++;
        v.seen[k] = sig; v.q.push(sl);
      });
      var r2 = {}; Object.keys(rx).forEach(function (f) { if (f !== 'people') r2[f] = rx[f]; });
      r2.people = []; r2.retrieved = v.count; r2.savedInBatches = v.count;
      var s2 = {}; Object.keys(snap).forEach(function (f) { s2[f] = snap[f]; });
      s2.reactions = r2; snap = s2;
    }
    v.snapshot = snap;
  }
  function runPoll(R, k, max) {
    tick();
    var v = R && R[k];
    if (!v) return JSON.stringify({ lost: true });
    var fresh = v.q ? v.q.splice(0, max || 300) : [];
    var left = v.q ? v.q.length : 0;
    // The final answer is handed over only once every queued person has been taken.
    if (v.done && !left) { delete R[k]; return JSON.stringify({ done: true, result: v.result, error: v.error, fresh: fresh }); }
    return JSON.stringify({ done: false, partial: v.partial || null, snapshot: v.snapshot || null, fresh: fresh, queued: left });
  }
  function memClear(k) { try { localStorage.removeItem(k); } catch (e) { /* off */ } }
  async function readReactions(o, progress) {
    o = o || {};
    var st = pageState();
    if (st.signedOut) return { status: 'signed_out', people: [], diagnostics: { page: st } };
    if (o.fastRead === true) installTap();
    invalidate();
    if (progress) progress({stage:'reaction_detect_dialog'}, []);
    var root = reactionsRoot(null);
    var counter = null, s = null;
    if (!root) {
      await waitFor(function () { return findPosts().posts.length || openDialogs().length; }, o.firstWait || 10000, 400);
      invalidate();
      if (progress) progress({stage:'reaction_resolve_post'}, []);
      s = resolveScope(o);
      if (!s.scope) return { status: s.how === 'ambiguous' ? 'ambiguous_post' : 'post_not_found', people: [], candidates: s.candidates || null, diagnostics: { page: pageState(), dom: domShape() } };
      if (progress) progress({stage:'reaction_find_counter'}, []);
      counter = findReactionCounter(s.scope);
      if (counter.error) return { status: counter.error === 'missing' ? 'reaction_counter_missing' : 'reaction_counter_ambiguous', people: [], candidates: counter.candidates, error: 'Reaction count control ' + counter.error, diagnostics: { page: pageState(), dom: domShape({ scope: s.how }) } };
      var link = counter.el.closest('a[href]');
      if (link && /linkedin\.com/.test(link.href) && link.href.split('#')[0] !== location.href.split('#')[0]) return { status: 'navigate', url: link.href, expectedTotal: counter.total };
      if (progress) progress({stage:'reaction_open_dialog', expectedTotal:counter.total}, []);
      if (!safeClick(counter.el, 'open_reactions')) return { status: 'reaction_counter_refused', people: [], diagnostics: { dom: domShape() } };
      var scopeDialog = s.scope.closest('[role=dialog],[aria-modal=true],dialog[open]');
      root = await waitFor(function () { invalidate(); return reactionsRoot(scopeDialog); }, 15000, 300);
      if (!root) return { status: 'reaction_dialog_not_found', people: [], expectedTotal: counter.total, diagnostics: { page: pageState(), dom: domShape(), sheet: sheetShape() } };
    }
    if (progress) progress({stage:'reaction_wait_rows'}, []);
    await waitFor(function () { invalidate(); return personRows(root).length; }, 12000, 300);
    invalidate();
    var tabs = reactionTabs(root);
    var allTab = tabs.find(function (t) { return t.all; });
    var expectedTotal = allTab && allTab.count != null ? allTab.count : (counter ? counter.total : (o.expectedTotal || null));
    if (counter && counter.total && expectedTotal && expectedTotal > counter.total * 2) expectedTotal = counter.total;
    // The post's counter (read with the comments) is reliable: a much smaller number comes from something else
    // (a few faces under the post, a tab of one type).
    if (o.expectedTotal && (!expectedTotal || expectedTotal < o.expectedTotal * 0.5)) expectedTotal = o.expectedTotal;
    var people = {}, perTab = [];
    var mk = memKey(o), lastSave = 0, restored = 0;
    if (mk && o.freshExtraction === true) memClear(mk);
    if (mk) { var old = memLoad(mk); Object.keys(old).forEach(function (k) { people[k] = old[k]; }); restored = Object.keys(old).length; }
    var progress2 = function (p, list) { if (mk && Date.now() - lastSave > 5000) { memSave(mk, people); lastSave = Date.now(); } if (progress) progress(p, list); };
    window.__cmgLiExpected = expectedTotal;
    if (allTab) { safeClick(allTab.el, 'tab'); await sleep(600); }
    if (progress) progress({stage:'reaction_collect', expectedTotal:expectedTotal, reactionsRead:Object.keys(people).length}, Object.keys(people).map(function(k){return people[k];}));
    var fast = null;
    if (o.fastRead === true) {
      // The first piece is asked for by the page when the list opens: give it a moment, scroll once if needed.
      await waitFor(function () { return window.__cmgLiTap && window.__cmgLiTap.reactions; }, 4000, 300);
      if (!(window.__cmgLiTap && window.__cmgLiTap.reactions)) { (scrollers(root)[0] || root).scrollTop += 2000; await waitFor(function () { return window.__cmgLiTap && window.__cmgLiTap.reactions; }, 5000, 300); }
      var T0 = window.__cmgLiTap;
      // No request seen (the list is not drawn while the app is in the background, or LinkedIn preloaded
      // it): the app tries LinkedIn's reaction addresses itself for this post, one request each.
      var probe = o.nativeFast === true && !(T0 && T0.reactions) ? reactionProbes(o) : null;
      if (o.nativeFast === true && ((T0 && T0.reactions) || (probe && probe.length))) {
        if (!(T0 && T0.reactions)) T0 = { reactions: { url: probe[0], headers: { 'x-restli-protocol-version': '2.0.0', accept: 'application/vnd.linkedin.normalized+json+2.1' } } };
        // The app itself asks for the pieces (it keeps going when Android freezes this page in the
        // background) and saves the people on the server; this page waits for its answer.
        var h0 = {}; Object.keys(T0.reactions.headers || {}).forEach(function (k) { h0[k] = T0.reactions.headers[k]; });
        if (!Object.keys(h0).some(function (k) { return /^csrf-token$/i.test(k); })) { var js0 = (document.cookie.match(/JSESSIONID="?([^";]+)/) || [])[1]; if (js0) h0['csrf-token'] = js0; }
        window.__cmgLiNativeDone = null;
        if (progress) progress({ stage: 'reaction_native', expectedTotal: expectedTotal, reactionsRead: Object.keys(people).length, fastReq: probe ? { url: T0.reactions.url, headers: h0, probe: probe } : { url: T0.reactions.url, headers: h0 } }, Object.keys(people).map(function (k) { return people[k]; }));
        var waitedFrom = Date.now();
        while (!window.__cmgLiNativeDone && !stopRequested() && Date.now() - waitedFrom < 45 * 60000) await sleep(1000);
        fast = Object.assign({ used: true, native: true, probed: !!probe }, window.__cmgLiNativeDone || { reason: stopRequested() ? 'stopped' : 'no_answer' });
        if (fast.reason === 'no_api') fast.used = false;
      } else fast = await apiReadReactions(people, expectedTotal, progress2);
      perTab.push(Object.assign({ tab: 'fast' }, fast, { total: fast.native ? fast.total : Object.keys(people).length }));
    }
    var d1 = {};
    var haveFast = fast && fast.used ? (fast.native ? (fast.total || 0) : Object.keys(people).length) : 0;
    var fastDone = !!(fast && fast.used && expectedTotal != null && haveFast >= expectedTotal * 0.97);
    if (fastDone) {
      // Fast read got (nearly) everything: the page list is not scrolled again.
      perTab.push({ tab: 'all', expected: expectedTotal, read: 0, skipped: 'fast_read', total: Object.keys(people).length });
    } else {
    var readAll = await collectPeople(root, null, expectedTotal, people, progress2, d1);
    perTab.push(Object.assign({ tab: 'all', expected: expectedTotal, read: readAll, total: Object.keys(people).length }, d1));
    }
    if (readAll == null) readAll = Object.keys(people).length;
    var cats = tabs.filter(function (t) { return !t.all && t.type; });
    var fromIcons = function (type) { return Object.keys(people).filter(function (k) { return people[k].reaction === type; }).length; };
    for (var i = 0; i < cats.length && !fastDone; i++) {
      if (stopRequested()) break;
      // The "All" list already shows each person's reaction picture: a category whose count is reached from
      // those pictures is not read again (halves the time on big posts).
      if (cats[i].count != null && readAll >= (expectedTotal || 0) && fromIcons(cats[i].type) >= cats[i].count) { perTab.push({ tab: cats[i].type, expected: cats[i].count, read: fromIcons(cats[i].type), fromIcons: true }); continue; }
      var t = reactionTabs(root).find(function (x) { return x.type === cats[i].type && !x.all; }) || cats[i];
      var firstBefore = personRows(root)[0];
      if (!safeClick(t.el, 'tab')) { perTab.push({ tab: t.type, expected: t.count, read: 0, error: 'tab_refused' }); continue; }
      await waitFor(function () { var f = personRows(root)[0]; return attr(t.el, 'aria-selected') === 'true' || (f && f !== firstBefore); }, 4000, 250);
      await sleep(400);
      var dt = {};
      var read = await collectPeople(root, t.type, t.count, people, progress2, dt);
      perTab.push(Object.assign({ tab: t.type, expected: t.count, read: read }, dt));
    }
    // Still far from LinkedIn's count: close and reopen the list (LinkedIn starts loading again) and keep
    // adding to what is already known, up to two more passes.
    for (var pass = 2; pass <= 3 && !fastDone && counter && s && expectedTotal != null && !stopRequested() && Object.keys(people).length < expectedTotal * 0.97; pass++) {
      var cb = controls(root.closest('[role=dialog],[aria-modal=true],dialog[open]') || root).find(function (b) { return /^(dismiss|close|fermer|ignorer|cerrar|schlie[ßs]en)\b/i.test(label(b) || ownText(b)); });
      if (cb) safeClick(cb, 'close');
      await sleep(1500);
      var c2 = findReactionCounter(s.scope);
      if (c2.error || !safeClick(c2.el, 'open_reactions')) break;
      var root2 = await waitFor(function () { return reactionsRoot(s.scope.closest('[role=dialog],[aria-modal=true],dialog[open]')); }, 9000, 300);
      if (!root2) break;
      root = root2;
      await waitFor(function () { return personRows(root).length; }, 6000, 300);
      await sleep(800);
      var d2 = {};
      var again = await collectPeople(root, null, expectedTotal, people, progress2, d2);
      perTab.push(Object.assign({ tab: 'all', pass: pass, expected: expectedTotal, read: again, total: Object.keys(people).length }, d2));
    }
    if (mk) memSave(mk, people);
    var list = Object.keys(people).map(function (k) { return people[k]; });
    var byType = {}, icons = {};
    list.forEach(function (p) { var k = p.reaction || 'unknown'; byType[k] = (byType[k] || 0) + 1; if (p.reaction && p.reactionIconUrl && !icons[p.reaction] && p.reactionFromIcon === p.reaction) icons[p.reaction] = p.reactionIconUrl; });
    var gi = window.__cmgLiIcons || {}; Object.keys(gi).forEach(function (k) { if (gi[k] && !icons[k]) icons[k] = gi[k]; });
    tabs.forEach(function (t) { if (t.type && !icons[t.type]) { var u = iconUrl(qsa(t.el, 'img,svg')[0]); if (u) icons[t.type] = u; } });
    var best = {}; perTab.forEach(function (x) { if (!best[x.tab] || x.read > best[x.tab].read) best[x.tab] = x; });
    var missing = Object.keys(best).map(function (k) { return best[k]; }).filter(function (x) { return x.expected != null && x.read < x.expected; }).map(function (x) { return { tab: x.tab, expected: x.expected, read: x.read, missing: x.expected - x.read }; });
    var anonymous = qsa(root, 'li,[role=listitem]').filter(function (li) { return vis(li) && !qsa(li, PROFILE_LINK).length && /linkedin member|membre de linkedin|miembro de linkedin/i.test(txt(li)); }).length;
    var complete = expectedTotal != null && list.length + anonymous >= expectedTotal;
    if (complete) { missing = []; if (mk) memClear(mk); }
    if (o.close !== false) {
      var closeBtn = controls(root.closest('[role=dialog],[aria-modal=true],dialog[open]') || root).find(function (b) { return /^(dismiss|close|fermer|ignorer|cerrar|schlie[ßs]en)\b/i.test(label(b) || ownText(b)); });
      if (closeBtn) safeClick(closeBtn, 'close');
    }
    var res = {
      status: list.length ? 'ok' : 'no_people_read',
      people: list,
      retrieved: list.length,
      anonymousRows: anonymous,
      expectedTotal: expectedTotal,
      byType: byType,
      reactionIcons: icons,
      categories: tabs.map(function (t) { return { label: t.label, type: t.all ? 'all' : t.type, count: t.count }; }),
      perCategory: perTab,
      missing: missing,
      restoredFromMemory: restored || undefined,
      fastRead: fast || undefined,
      passes: perTab.filter(function (x) { return x.tab === 'all'; }).length,
      complete: complete && !stopRequested(),
      partial: !complete || stopRequested(),
      stopped: stopRequested(),
      untyped: list.filter(function (p) { return !p.reaction; }).length,
      note: complete ? 'Every reaction counted by LinkedIn was read.' : (expectedTotal == null ? 'LinkedIn shows no total here: completeness cannot be checked.' : 'Read ' + list.length + (anonymous ? ' (+' + anonymous + ' private members)' : '') + ' of ' + expectedTotal + ' reactions; the rest was not loaded by LinkedIn.'),
      coverage: expectedTotal ? Math.round(list.length * 1000 / expectedTotal) / 10 : null,
    };
    // LinkedIn serves at most ~3 000 people per list: say so instead of hiding the gap.
    var capped = fast && (/416/.test(String(fast.reason || '')) || (fast.passes || []).some(function (x) { return /416/.test(String(x.reason || '')); }));
    if (capped && expectedTotal && list.length < expectedTotal) {
      res.inaccessible = expectedTotal - list.length;
      res.limitNote = 'LinkedIn gives at most about 3 000 people per reaction list (HTTP 416 beyond): ' + res.inaccessible + ' reactions are not accessible' + ((fast.passes || []).length > 1 ? ' even with each reaction type read on its own.' : '.');
      res.note = res.note + ' ' + res.limitNote;
    }
    if (res.status !== 'ok' || o.diagnose) res.diagnostics = { page: pageState(), dom: domShape({ tabs: tabs.length }), sheet: sheetShape(root) };
    else res.diagnostics = { clicks: clickLog.slice(-25) };
    var fr = personRows(root)[0];
    res.diagnostics.rowLayout = fr ? skeleton(fr.row).slice(0, 2000) : null;
    if (o.fastRead === true && window.__cmgLiTap) res.diagnostics.requestsSeen = (window.__cmgLiTap.seen || []).slice(-20);
    return res;
  }

  /** Is the target post's comment panel already open here? (then the caller must not navigate away) */
  function targetOpen(o) {
    o = o || {};
    var want = urnFromString(o.postUrl || '');
    var id = want ? want.split(':').pop() : '';
    var present = !want || location.href.indexOf(id) >= 0 || findPosts().posts.some(function (p) { return sameTarget(p.urn || urnOf(p.el), want); });
    var s = resolveScope(o);
    var open = present && !!s.scope && (s.how === 'open_panel' || s.how === 'marked' || s.how === 'urn' || s.how === 'single_post' || s.how === 'post_page_main') && commentBlocks(widenForComments(s.scope)).length > 0;
    return { open: open, present: present, how: s.how };
  }
  /** On a people search page: the profile whose name contains every word of the given name. */
  function findProfile(o) {
    var want = tokens((o && o.name) || '');
    var seen = {};
    var hits = qsa(document, 'a[href*="/in/"]').filter(function (a) { return vis(a) && !isChrome(a); }).map(function (a) {
      var href = profileUrl(a.href || attr(a, 'href'));
      if (!href || seen[href]) return null;
      var name = nameLines(a)[0] || cleanName(label(a));
      if (!name) return null;
      seen[href] = 1;
      var n = norm(name);
      return want.length && want.every(function (w) { return n.indexOf(w) >= 0; }) ? { name: name, profileUrl: href } : null;
    }).filter(Boolean);
    return { profiles: hits.slice(0, 5), unique: hits.length === 1 };
  }
  /** Keeps a result under the relay's size limit: photos and long texts are cut first, never silently. */
  function fit(res, max) {
    max = max || 230000;
    function size() { return JSON.stringify(res).length; }
    if (size() <= max) return res;
    res.truncated = true;
    var lists = [];
    function add(owner, key, name) {
      if (owner && Array.isArray(owner[key])) lists.push({ owner: owner, rows: owner[key], key: key, name: name });
    }
    add(res, 'people', 'people');
    add(res, 'comments', 'comments');
    add(res, 'posts', 'posts');
    add(res.comments, 'comments', 'comments.comments');
    add(res.reactions, 'people', 'reactions.people');
    function each(fn) { lists.forEach(function (l) { l.rows.forEach(function (p) { if (p && typeof p === 'object') fn(p); }); }); }
    [res, res.comments, res.reactions].forEach(function (o) { if (o && o.diagnostics) delete o.diagnostics.dom; });
    each(function (p) { if (typeof p.reactionIconUrl === 'string' && /^data:/.test(p.reactionIconUrl)) delete p.reactionIconUrl; });
    if (size() <= max) return res;
    // Full extraction: the reacting people already went to the server in batches of 50 while reading, so
    // they are shortened first; comments keep their texts and their authors' photos.
    if (res.reactions && Array.isArray(res.reactions.people) && res.comments && typeof res.comments === 'object') {
      var rp = res.reactions.people;
      while (size() > max && rp.length) rp.length = Math.max(0, Math.floor(rp.length * 0.8) - 1);
      res.reactions.peopleInBatches = true;
      if (size() <= max) return res;
    }
    each(function (p) { if (typeof p.text === 'string' && p.text.length > 1200) { p.text = p.text.slice(0, 1200) + '…'; res.textsShortened = true; } });
    if (size() <= max) return res;
    each(function (p) {
      ['imageDataUrl', 'photoUrl', 'authorPhotoUrl', 'imageUrl', 'images'].forEach(function (k) {
        if (p[k] != null) { delete p[k]; res.photosDropped = true; }
      });
    });
    while (size() > max) {
      var l = lists.filter(function (x) { return x.rows.length > 0; }).sort(function (a, b) { return JSON.stringify(b.rows).length - JSON.stringify(a.rows).length; })[0];
      if (!l) break;
      l.rows.length = Math.floor(l.rows.length * 0.85);
      res.cutTo = res.cutTo || {}; res.cutTo[l.name] = l.rows.length;
      l.owner.complete = false; l.owner.partial = true; l.owner.retrieved = l.rows.length;
      l.owner.note = 'Result shortened to fit the relay size limit; displayed counts are unchanged.';
      if (l.key === 'comments') {
        l.owner.topLevel = l.rows.filter(function (p) { return p && !p.isReply; }).length;
        l.owner.replies = l.rows.filter(function (p) { return p && p.isReply; }).length;
        if (res.consistency) { res.consistency.commentsRead = l.rows.length; res.consistency.commentsComplete = false; }
      }
      if (l.key === 'people') {
        if (res.consistency) { res.consistency.reactionsRead = l.rows.length; res.consistency.reactionsComplete = false; }
      }
      if (res.status === 'ok') res.status = 'partial';
    }
    if (size() > max) res.sizeLimitExceeded = true;
    return res;
  }

  /**
   * Comments, then reactions, on the target post. Each step is independent: a reaction failure keeps the
   * comments already read, and the result says which step failed and why.
   */
  async function readPostFull(o, progress) {
    o = o || {};
    var c, r;
    try { c = await readComments(o, progress); } catch (e) { c = { status: 'error', error: String(e && e.message || e), comments: [] }; }
    if (c.status === 'navigate') return { status: 'navigate', stage: 'comments', url: c.url };
    if (progress) progress({ stage: 'reactions', commentsRead: (c.comments || []).length, commentsExpected: c.displayedCount == null ? null : c.displayedCount }, { status: 'partial', post: c.post || null, postUrl: c.postUrl || null, comments: c, reactions: { people: [], complete: false, partial: true } });
    if (stopRequested()) r = { status: 'stopped', stopped: true, people: [], retrieved: 0, complete: false, partial: true, missing: [], note: 'Stopped on request before the reactions were read.' };
    // The post's own reaction counter (read with the comments) is the target when the list shows no total.
    else try { r = await readReactions(Object.assign({}, o, { postUrl: o.postUrl || c.postUrl || '', freshExtraction: o.freshExtraction === true, expectedTotal: o.expectedTotal || (c.post && c.post.reactionCount) || null }), function (p, people) { if (progress) progress(p, { status: 'partial', post: c.post || null, postUrl: c.postUrl || null, comments: c, reactions: { people: people || [], retrieved: (people || []).length, complete: false, partial: true } }); }); } catch (e2) { r = { status: 'error', error: String(e2 && e2.message || e2), people: [] }; }
    var post = c.post || null;
    // The reaction list's own total is LinkedIn's real count; the number read on the post can be a
    // comment's counter once the comments are expanded.
    if (post && r.expectedTotal != null && post.reactionCount !== r.expectedTotal && !(post.reactionCount && r.expectedTotal < post.reactionCount * 0.5)) { post.reactionCountOnPost = post.reactionCount; post.reactionCount = r.expectedTotal; }
    var out = {
      // ok = complete; partial = something read but not everything (or stopped on request); failed = nothing.
      readerVersion: VERSION,
      status: c.status !== 'ok' && r.status !== 'ok' && !(r.people || []).length ? 'failed' : (c.status === 'ok' && r.status === 'ok' && c.complete !== false && r.complete === true && !stopRequested() ? 'ok' : 'partial'),
      stoppedByUser: stopRequested(),
      post: post,
      postUrl: c.postUrl || (post && post.postUrl) || null,
      comments: c,
      reactions: r,
      consistency: {
        commentsDisplayed: c.displayedCount == null ? null : c.displayedCount,
        commentsRead: (c.comments || []).length,
        commentsComplete: c.complete == null ? null : c.complete,
        reactionsDisplayed: r.expectedTotal == null ? (post ? post.reactionCount : null) : r.expectedTotal,
        reactionsRead: (r.people || []).length,
        reactionsComplete: r.complete == null ? null : r.complete,
      },
    };
    if (r.status === 'navigate') out.reactionsNavigate = r.url;
    return fit(out);
  }

  var pub = function (f) { return function () { invalidate(); return f.apply(null, arguments); }; };
  window.__cmgLi = {
    version: VERSION,
    pageState: pub(pageState),
    dismissBlockers: pub(dismissBlockers),
    domShape: pub(domShape),
    findPosts: function (root) { invalidate(); return findPosts(root).posts.map(extractPost); },
    collectPosts: pub(collectPosts),
    searchPosts: pub(searchPosts),
    ensurePostsFilter: pub(ensurePostsFilter),
    typeSearch: pub(typeSearch),
    resolveScope: function (o) { invalidate(); var s = resolveScope(o); return { found: !!s.scope, how: s.how, candidates: s.candidates || null }; },
    markTarget: pub(markTarget),
    targetOpen: pub(targetOpen),
    readComments: pub(readComments),
    // Marks the comment to answer again right before replying: LinkedIn redraws comments and the mark set while
    // reading can be gone (live 4 Dec: target found, then 0 marked element when the reply started).
    markReply: function (id) { invalidate(); var s = resolveScope({}); var sc = liveScope(s.scope ? widenForComments(s.scope) : document.body); return markReplyTarget(sc, id) || markReplyTarget(document.body, id); },
    readReactions: pub(readReactions),
    runProgress: runProgress,
    runPoll: runPoll,
    tick: tick,
    readPostFull: pub(readPostFull),
    findProfile: pub(findProfile),
    fit: fit,
    _test: { isLoadMore: isLoadMore, replyTotalOf: replyTotalOf, cleanCommentText: cleanCommentText, sameCommentId: sameCommentId, reactionProbes: reactionProbes, apiPeople: apiPeople, apiReadReactions: apiReadReactions, installTap: installTap, actionKind: actionKind, isOverflow: isOverflow, refusal: refusal, safeClick: safeClick, classifyReaction: classifyReaction, parseCount: parseCount, reactionTotal: reactionTotal, cleanName: cleanName, urnFromString: urnFromString, clickLog: clickLog, matchScore: matchScore, samePost: samePost, mergePosts: mergePosts, cleanPostText: cleanPostText, postKey: postKey },
  };
})();
