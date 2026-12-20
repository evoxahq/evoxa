'use strict';

const express = require('express');
const dns = require('dns').promises;
const net = require('net');
const { chromium } = require('playwright');

const PORT = parseInt(process.env.PORT || '8787', 10);
const API_TOKEN = String(process.env.EVOXA_BROWSER_TOKEN || '').trim();
const REQ_TIMEOUT_MS = parseInt(process.env.NAV_TIMEOUT_MS || '15000', 10);
const MAX_CONTENT_CHARS = 8000;

const app = express();
app.use(express.json({ limit: '256kb' }));

let browserPromise = null;
async function getBrowser() {
  if (!browserPromise) {
    browserPromise = chromium.launch({
      headless: true,
      args: ['--no-sandbox', '--disable-dev-shm-usage']
    });
  }
  return browserPromise;
}

function isPrivateIp(ip) {
  if (!ip) return true;
  if (ip.startsWith('::ffff:')) ip = ip.slice(7);
  if (net.isIPv4(ip)) {
    const p = ip.split('.').map(Number);
    if (p[0] === 0 || p[0] === 10 || p[0] === 127) return true;
    if (p[0] === 169 && p[1] === 254) return true;
    if (p[0] === 172 && p[1] >= 16 && p[1] <= 31) return true;
    if (p[0] === 192 && p[1] === 168) return true;
    if (p[0] >= 224) return true;
    return false;
  }
  if (net.isIPv6(ip)) {
    const low = ip.toLowerCase();
    return low === '::1' || low.startsWith('fc') || low.startsWith('fd') || low.startsWith('fe80');
  }
  return true;
}

async function assertSafePublicUrl(rawUrl) {
  let u;
  try { u = new URL(String(rawUrl || '')); }
  catch { throw new Error('Invalid URL'); }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') {
    throw new Error('Only HTTP/HTTPS URLs are permitted');
  }
  const host = u.hostname.toLowerCase();
  if (host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) {
    throw new Error('Local or internal hostnames are blocked');
  }
  if (net.isIP(host)) {
    if (isPrivateIp(host)) throw new Error('Private IP targets are blocked');
    return u.toString();
  }
  const addrs = await dns.lookup(host, { all: true });
  if (!addrs || !addrs.length || addrs.some(a => isPrivateIp(a.address))) {
    throw new Error('Target resolves to a private or unroutable address');
  }
  return u.toString();
}

function authMiddleware(req, res, next) {
  if (!API_TOKEN) {
    return res.status(503).json({ ok: false, error: 'Server EVOXA_BROWSER_TOKEN is not configured' });
  }
  const hdr = String(req.headers.authorization || '');
  const token = hdr.startsWith('Bearer ') ? hdr.slice(7).trim() : '';
  if (!token || token !== API_TOKEN) {
    return res.status(401).json({ ok: false, error: 'Unauthorized' });
  }
  next();
}

async function createIsolatedContext() {
  const browser = await getBrowser();
  const ctx = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126.0.0.0 Safari/537.36',
    javaScriptEnabled: true,
    acceptDownloads: false
  });
  await ctx.route('**/*', route => {
    const rUrl = route.request().url();
    if (!/^https?:\/\//i.test(rUrl)) return route.abort();
    const type = route.request().resourceType();
    if (type === 'image' || type === 'media' || type === 'font') return route.abort();
    return route.continue();
  });
  return ctx;
}

async function extractPageData(page) {
  return await page.evaluate((maxChars) => {
    const url = location.href;
    const htmlLow = document.documentElement.innerHTML.toLowerCase();
    const blockedCaptcha = /\/sorry\/|recaptcha|cf-turnstile|hcaptcha|verify you are human/.test(url.toLowerCase() + ' ' + htmlLow.slice(0, 8000));
    const title = document.title || '';
    const pub = (document.querySelector('meta[property="article:published_time"],meta[name="pubdate"],meta[name="date"],time[datetime]') || {}).content
      || (document.querySelector('time[datetime]') && document.querySelector('time[datetime]').getAttribute('datetime')) || '';
    const upd = (document.querySelector('meta[property="article:modified_time"]') || {}).content || '';

    const mainRoot = document.querySelector('article, main, [role="main"]') || document.body;
    const clone = mainRoot.cloneNode(true);
    clone.querySelectorAll('script,style,noscript,nav,footer,header,aside,iframe').forEach(el => el.remove());
    const text = String(clone.innerText || '').replace(/\s+/g, ' ').trim().slice(0, maxChars);

    const links = [];
    const seen = new Set();
    document.querySelectorAll('a[href]').forEach(a => {
      if (links.length >= 15) return;
      const href = a.href;
      const txt = (a.innerText || '').trim();
      if (href && /^https?:\/\//i.test(href) && txt.length >= 8 && !seen.has(href)) {
        seen.add(href);
        links.push({ title: txt.slice(0, 140), url: href });
      }
    });

    return { url, title, publishedAt: pub, updatedAt: upd, blockedCaptcha, text, links, retrievedAt: new Date().toISOString() };
  }, MAX_CONTENT_CHARS);
}

app.get('/health', (_req, res) => {
  res.json({ ok: true, engine: 'playwright-chromium', timestamp: new Date().toISOString() });
});

app.post('/api/browse', authMiddleware, async (req, res) => {
  let ctx = null;
  try {
    const safeUrl = await assertSafePublicUrl(req.body && req.body.url);
    ctx = await createIsolatedContext();
    const page = await ctx.newPage();
    page.setDefaultTimeout(REQ_TIMEOUT_MS);
    await page.goto(safeUrl, { waitUntil: 'domcontentloaded', timeout: REQ_TIMEOUT_MS });
    await page.waitForTimeout(700);
    const data = await extractPageData(page);
    if (data.blockedCaptcha) {
      return res.json({ ok: false, blocked: true, error: 'Target page presented a CAPTCHA or anti-bot gate', url: data.url });
    }
    res.json({ ok: true, page: data });
  } catch (e) {
    res.status(400).json({ ok: false, error: String(e.message || e) });
  } finally {
    if (ctx) await ctx.close().catch(() => {});
  }
});

app.post('/api/google-search', authMiddleware, async (req, res) => {
  let ctx = null;
  try {
    const query = String((req.body && req.body.query) || '').trim();
    const region = String((req.body && req.body.region) || '').toLowerCase() === 'india' ? 'in' : 'us';
    if (!query) return res.status(400).json({ ok: false, error: 'Missing query' });

    const searchUrl = 'https://www.google.com/search?q=' + encodeURIComponent(query) + '&gl=' + region + '&hl=en';
    ctx = await createIsolatedContext();
    const page = await ctx.newPage();
    page.setDefaultTimeout(REQ_TIMEOUT_MS);
    await page.goto(searchUrl, { waitUntil: 'domcontentloaded', timeout: REQ_TIMEOUT_MS });
    await page.waitForTimeout(900);

    const out = await page.evaluate(() => {
      const blockedCaptcha = /\/sorry\/|recaptcha|verify you are human/i.test(location.href + ' ' + document.body.innerText.slice(0, 1200));
      let aiOverview = { present: false, summary: '', citations: [] };
      const ovBlocks = Array.from(document.querySelectorAll('[data-al], [data-attrid="wa:/description"], [jsname]')).filter(el => {
        const t = (el.innerText || '').trim();
        return /^AI Overview\b/i.test(t) && t.length > 40 && t.length < 4000;
      });
      if (ovBlocks.length) {
        const box = ovBlocks[0];
        const citLinks = [];
        const seen = new Set();
        box.querySelectorAll('a[href^="http"]').forEach(a => {
          if (!a.href.includes('google.com') && !seen.has(a.href) && citLinks.length < 8) {
            seen.add(a.href);
            citLinks.push({ title: (a.innerText || a.hostname).trim().slice(0, 120), url: a.href });
          }
        });
        aiOverview = {
          present: true,
          summary: (box.innerText || '').replace(/^AI Overview\s*/i, '').trim().slice(0, 2200),
          citations: citLinks
        };
      }
      const organicResults = [];
      const seenUrls = new Set();
      document.querySelectorAll('#search a h3, #rso a h3').forEach(h3 => {
        const a = h3.closest('a');
        if (!a || !/^https?:\/\//.test(a.href) || a.href.includes('google.com') || seenUrls.has(a.href)) return;
        seenUrls.add(a.href);
        const container = a.closest('.g, [data-hveid]') || a.parentElement;
        const snippet = container ? (container.innerText || '').replace(h3.innerText, '').trim().slice(0, 320) : '';
        organicResults.push({ title: h3.innerText.trim(), url: a.href, snippet });
      });
      return { blockedCaptcha, aiOverview, organicResults: organicResults.slice(0, 8), retrievedAt: new Date().toISOString() };
    });

    if (out.blockedCaptcha) {
      return res.json({ ok: false, blocked: true, error: 'Google presented an anti-bot/CAPTCHA gate' });
    }
    res.json({ ok: true, ...out });
  } catch (e) {
    res.status(500).json({ ok: false, error: String(e.message || e) });
  } finally {
    if (ctx) await ctx.close().catch(() => {});
  }
});

app.post('/api/research', authMiddleware, async (req, res) => {
  const query = String((req.body && req.body.query) || '').trim();
  const region = String((req.body && req.body.region) || '');
  const maxPages = Math.min(3, Math.max(1, parseInt((req.body && req.body.maxPages) || '2', 10)));
  if (!query) return res.status(400).json({ ok: false, error: 'Missing query' });

  let ctx = null;
  try {
    ctx = await createIsolatedContext();
    const page = await ctx.newPage();
    page.setDefaultTimeout(REQ_TIMEOUT_MS);

    const searchUrl = 'https://www.google.com/search?q=' + encodeURIComponent(query) +
      (region.toLowerCase() === 'india' ? '&gl=in' : '&gl=us') + '&hl=en';
    await page.goto(searchUrl, { waitUntil: 'domcontentloaded', timeout: REQ_TIMEOUT_MS });
    await page.waitForTimeout(900);

    const sData = await page.evaluate(() => {
      const blockedCaptcha = /\/sorry\/|recaptcha|verify you are human/i.test(location.href + ' ' + document.body.innerText.slice(0, 1000));
      let aiOverview = { present: false, summary: '', citations: [] };
      const ov = Array.from(document.querySelectorAll('[data-al], [data-attrid="wa:/description"], [jsname]')).find(el => {
        const t = (el.innerText || '').trim();
        return /^AI Overview\b/i.test(t) && t.length > 40 && t.length < 4000;
      });
      if (ov) {
        const cits = [];
        ov.querySelectorAll('a[href^="http"]').forEach(a => {
          if (!a.href.includes('google.com') && cits.length < 6) cits.push({ title: (a.innerText || a.hostname).trim(), url: a.href });
        });
        aiOverview = { present: true, summary: (ov.innerText || '').replace(/^AI Overview\s*/i, '').trim().slice(0, 2200), citations: cits };
      }
      const organic = [];
      const seen = new Set();
      document.querySelectorAll('#search a h3, #rso a h3').forEach(h3 => {
        const a = h3.closest('a');
        if (!a || !/^https?:\/\//.test(a.href) || a.href.includes('google.com') || seen.has(a.href) || organic.length >= 6) return;
        seen.add(a.href);
        organic.push({ title: h3.innerText.trim(), url: a.href });
      });
      return { blockedCaptcha, aiOverview, organic };
    });

    if (sData.blockedCaptcha) {
      return res.json({ ok: false, blocked: true, error: 'Google search gate detected; cannot extract pages autonomously here.' });
    }

    const targets = [];
    const targetSeen = new Set();
    (sData.aiOverview.citations || []).concat(sData.organic || []).forEach(c => {
      if (c && c.url && !targetSeen.has(c.url) && targets.length < maxPages) {
        targetSeen.add(c.url);
        targets.push(c.url);
      }
    });

    const pages = [];
    for (const targetUrl of targets) {
      try {
        const safeUrl = await assertSafePublicUrl(targetUrl);
        await page.goto(safeUrl, { waitUntil: 'domcontentloaded', timeout: REQ_TIMEOUT_MS });
        await page.waitForTimeout(600);
        const extracted = await extractPageData(page);
        if (!extracted.blockedCaptcha) pages.push(extracted);
      } catch (err) {
        pages.push({ url: targetUrl, title: '', error: String(err.message || err), text: '' });
      }
    }

    res.json({
      ok: true,
      query,
      aiOverview: sData.aiOverview,
      organicResults: sData.organic,
      pages,
      retrievedAt: new Date().toISOString()
    });
  } catch (e) {
    res.status(500).json({ ok: false, error: String(e.message || e) });
  } finally {
    if (ctx) await ctx.close().catch(() => {});
  }
});

app.listen(PORT, '0.0.0.0', () => {
  console.log('EVOXA Playwright Browser Service listening on :' + PORT);
});
