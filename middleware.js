// ================================================================
//  middleware.js — حماية /admin/* و /api?action=admin
//  - Vercel Edge Middleware (يعمل قبل تحميل الصفحة)
//  - فحص حالة البوابة من Supabase (Cache 30 ثانية)
//  - فحص وجود Cookie الجلسة
//  - مسارات مستثناة: enter.html, emergency-unlock.html, login page, static
// ================================================================

// ================================================================
//  🔧 الثوابت
// ================================================================
const CACHE_TTL_MS = 5 * 1000;

// مسارات مسموحة بدون Cookie
const PUBLIC_ADMIN_PAGES = [
  '/admin',
  '/admin/',
  '/admin/index',
  '/admin/index.html',
  '/admin/enter',
  '/admin/enter.html',
  '/admin/emergency-unlock',
  '/admin/emergency-unlock.html'
];

// innerActions مسموحة بدون Cookie
const PUBLIC_ADMIN_ACTIONS = [
  'login',
  'verify',
  'checkStatus',
  'consumeLoginLink',
  'emergencyUnlock',
  'initSuperAdmin',
  'health',
  'requestPasswordChange',
  'changePasswordWithToken',
  'iDidntRequest'
];

// ================================================================
//  H-11: OG Tags Injection (server-side)
//  scrapers (Facebook/Twitter/WhatsApp) لا تنفّذ JS ولا تنتظر fetch
//  header.html يُحمَّل عبر fetch() بعد DOMContentLoaded → JS OG = dead
//  الحل: server-side injection عبر middleware
// ================================================================

const OG_MAP = {
  '/': {
    title: 'KidCode-EG - أمان طفلك في صفحة واحدة',
    description: 'نظام QR Code آمن لحماية الأطفال وإعادتهم لأسرهم بسرعة. سجل طفلك الآن واحصل على رمز QR خاص به.',
    type: 'website'
  },
  '/about': {
    title: 'عن KidCode-EG - منصة مصرية لحماية الأطفال',
    description: 'تعرّف على KidCode-EG — منصة مصرية لحماية الأطفال باستخدام تقنية QR Code.',
    type: 'website'
  },
  '/contact': {
    title: 'تواصل معنا - KidCode-EG',
    description: 'تواصل مع فريق KidCode-EG — دعم فني، استفسارات، اقتراحات.',
    type: 'website'
  },
  '/faq': {
    title: 'الأسئلة الشائعة - KidCode-EG',
    description: 'إجابات شافية على جميع أسئلتك حول نظام KidCode-eg لحماية الأطفال.',
    type: 'website'
  },
  '/how-it-works': {
    title: 'مميزات الخدمة - KidCode-EG',
    description: 'دليل شامل لمميزات خدمة KidCode-EG — التسجيل، الباقات، الإشعارات، لوحة تحكم الأسرة، والأمان.',
    type: 'website'
  },
  '/reg': {
    title: 'سجّل طفلك - KidCode-EG',
    description: 'سجل طفلك الآن واحصل على رمز QR خاص به لحمايته في حالة فقدانه.',
    type: 'website'
  },
  '/demo-register': {
    title: 'جرب الخدمة مجاناً - KidCode-EG',
    description: 'جرب خدمة KidCode-EG مجاناً قبل الاشتراك — شاهد كيف يحمي رمز QR طفلك.',
    type: 'website'
  },
  '/privacy-policy': {
    title: 'سياسة الخصوصية - KidCode-EG',
    description: 'سياسة الخصوصية في KidCode-EG — كيف نجمع بياناتك ونحميها.',
    type: 'website'
  },
  '/terms-and-conditions': {
    title: 'الشروط والأحكام - KidCode-EG',
    description: 'الشروط والأحكام لاستخدام خدمة KidCode-EG.',
    type: 'website'
  },
  '/refund-policy': {
    title: 'سياسة الاسترداد - KidCode-EG',
    description: 'سياسة استرداد المبالغ في KidCode-EG — شروط الاسترداد خلال 14 يوماً.',
    type: 'website'
  },
  '/delivery-policy': {
    title: 'سياسة التسليم - KidCode-EG',
    description: 'سياسة تسليم الخدمة في KidCode-EG.',
    type: 'website'
  }
};

// Map clean URLs → actual .html files (avoid infinite loop: .html not in matcher)
const CLEAN_TO_FILE_MAP = {
  '/': '/index.html',
  '/about': '/about.html',
  '/contact': '/contact.html',
  '/faq': '/faq.html',
  '/how-it-works': '/how-it-works.html',
  '/reg': '/reg.html',
  '/demo-register': '/demoRegister.html',
  '/privacy-policy': '/privacy-policy.html',
  '/terms-and-conditions': '/terms-and-conditions.html',
  '/refund-policy': '/refund-policy.html',
  '/delivery-policy': '/delivery-policy.html'
};

const OG_IMAGE_URL = 'https://www.kidcode-eg.com/assets/images/og-image.jpg';
const OG_SITE_NAME = 'KidCode-EG';
const OG_CACHE_TTL_MS = 60 * 1000;

const ogHtmlCache = new Map();

function escapeAttr(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function buildOGTags(og, requestUrl) {
  const tags = [
    { property: 'og:title', content: og.title },
    { property: 'og:description', content: og.description },
    { property: 'og:image', content: OG_IMAGE_URL },
    { property: 'og:image:width', content: '1200' },
    { property: 'og:image:height', content: '630' },
    { property: 'og:url', content: requestUrl },
    { property: 'og:type', content: og.type || 'website' },
    { property: 'og:site_name', content: OG_SITE_NAME },
    { name: 'twitter:card', content: 'summary_large_image' },
    { name: 'twitter:title', content: og.title },
    { name: 'twitter:description', content: og.description },
    { name: 'twitter:image', content: OG_IMAGE_URL }
  ];

  return tags
    .map(function(t) {
      if (t.property) {
        return '<meta property="' + t.property + '" content="' + escapeAttr(t.content) + '">';
      }
      return '<meta name="' + t.name + '" content="' + escapeAttr(t.content) + '">';
    })
    .join('\n    ');
}

function injectOGTags(html, og, requestUrl) {
  if (/property=["']og:title["']/i.test(html)) return html;

  const injection = '\n    <!-- H-11: OG Tags (server-side) -->\n    ' +
    buildOGTags(og, requestUrl) + '\n';

  if (/<\/head>/i.test(html)) {
    return html.replace(/<\/head>/i, injection + '</head>');
  }
  return injection + html;
}

async function handleOGInjection(request, path) {
  const og = OG_MAP[path];
  if (!og) return undefined;

  const origin = new URL(request.url).origin;
  // ✅ Use clean URL (cleanUrls will serve the .html file)
  const htmlUrl = origin + path;

  // Cache hit?
  const now = Date.now();
  const cached = ogHtmlCache.get(path);
  if (cached && (now - cached.ts) < OG_CACHE_TTL_MS) {
    return new Response(
      injectOGTags(cached.html, og, request.url),
      {
        status: 200,
        headers: {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'public, max-age=60, s-maxage=60'
        }
      }
    );
  }

  // Fetch clean URL with skip header (prevents middleware recursion)
  try {
    const res = await fetch(htmlUrl, {
      cache: 'no-store',
      headers: { 'x-og-internal': '1' }
    });
    if (!res.ok) return undefined;

    const html = await res.text();
    ogHtmlCache.set(path, { html: html, ts: now });

    return new Response(
      injectOGTags(html, og, request.url),
      {
        status: 200,
        headers: {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'public, max-age=60, s-maxage=60'
        }
      }
    );
  } catch (e) {
    // Fall-through: let Vercel handle the request normally
    return undefined;
  }
}

// ================================================================
//  🗃️ Cache في الذاكرة
// ================================================================
let cachedPanelOpen = null;
let cacheTimestamp = 0;

// ================================================================
//  🔍 isPanelOpen — قراءة حالة البوابة من Supabase REST
// ================================================================
async function isPanelOpen() {
  const now = Date.now();

  if (cachedPanelOpen !== null && (now - cacheTimestamp) < CACHE_TTL_MS) {
    return cachedPanelOpen;
  }

  const supabaseUrl = process.env.SUPABASE_URL;
  const supabaseKey = process.env.SUPABASE_SECRET_KEY;

  if (!supabaseUrl || !supabaseKey) {
    // Fail-Close: لو الإعدادات ناقصة → مقفولة
    cachedPanelOpen = false;
    cacheTimestamp = now;
    return false;
  }

  try {
    const url = supabaseUrl +
      '/rest/v1/AppConfig?key=eq.admin_panel_enabled&select=value';

    const res = await fetch(url, {
      headers: {
        'apikey': supabaseKey,
        'Authorization': 'Bearer ' + supabaseKey
      }
    });

    if (!res.ok) {
      cachedPanelOpen = false;
      cacheTimestamp = now;
      return false;
    }

    const data = await res.json();
    const value = (Array.isArray(data) && data[0])
      ? String(data[0].value || '').trim()
      : '';

    cachedPanelOpen = (value === 'نعم');
    cacheTimestamp = now;
    return cachedPanelOpen;
  } catch (e) {
    // Fail-Close على أي خطأ
    cachedPanelOpen = false;
    cacheTimestamp = now;
    return false;
  }
}

// ================================================================
//  🎫 hasSessionToken — فحص وجود cookie أو Authorization header
//  - Cookie: بيجي تلقائيًا مع same-origin requests
//  - Authorization: core.js بيبعته مع كل API call
//  ملاحظة: نفحص الاتنين، لأن بعض المتصفحات بتحجب الـ cookies
//           أو الـ SameSite=Strict بيمنعها في بعض الحالات
// ================================================================
function hasSessionToken(request) {
  // 1. Cookie
  const cookieHeader = request.headers.get('cookie') || '';
  if (/(?:^|;\s*)admin_session=([^;]+)/.test(cookieHeader)) {
    return true;
  }

  // 2. Authorization: Bearer <token>
  const authHeader = request.headers.get('authorization') || '';
  if (/^Bearer\s+\S+/i.test(authHeader)) {
    return true;
  }

  return false;
}

// ================================================================
//  🚫 notFound — رد 404 موحد (إخفاء الوجود)
// ================================================================
function notFound() {
  return new Response(
    '<!DOCTYPE html><html><head><title>404</title></head>' +
    '<body style="font-family:sans-serif;text-align:center;padding:60px;">' +
    '<h1>404</h1><p>الصفحة غير موجودة</p></body></html>',
    {
      status: 404,
      headers: { 'Content-Type': 'text/html; charset=utf-8' }
    }
  );
}

// ================================================================
//  🚀 middleware — الدالة الرئيسية
// ================================================================
export default async function middleware(request) {
  const url = new URL(request.url);
  const path = url.pathname;

  // ✅ Skip middleware ONLY for internal OG fetch on public pages
  //    (NOT for /admin/* or /api — prevents bypass)
  if (request.headers.get('x-og-internal') === '1' && OG_MAP[path]) {
    return undefined;
  }

  // ─── 0. H-11: OG injection (public pages) ───
  if (OG_MAP[path]) {
    const ogRes = await handleOGInjection(request, path);
    if (ogRes) return ogRes;
    return undefined; // fall-through: Vercel handles rewrite
  }

  // ─── 1. المسارات العامة (خارج الحماية) ───
  if (path.startsWith('/css/')) return undefined;
  if (path.startsWith('/js/')) return undefined;
  if (path.startsWith('/admin/css/')) return undefined;
  if (path.startsWith('/admin/js/')) return undefined;

  // ─── 2. Emergency unlock دايماً مسموح (لا يحتاج بوابة مفتوحة) ───
  if (path === '/admin/emergency-unlock.html' || path === '/admin/emergency-unlock') {
    return undefined;
  }

  // ─── 3. البوابة مقفولة → 404 لكل المسارات المحمية ───
  const panelOpen = await isPanelOpen();

  // ─── 4. حماية /admin/* ───
  if (path.startsWith('/admin')) {
    const hasToken = hasSessionToken(request);

    // ✅ القاعدة الجديدة:
    //   - البوابة مقفولة + مفيش cookie → 404 (منع دخول جديد)
    //   - البوابة مقفولة + فيه cookie  → مسموح (الجلسة النشطة مستمرة)
    //   - الصفحات العامة (login) → مسموحة دايماً
    //   - صفحة enter → تحتاج بوابة مفتوحة

    // 4أ. صفحة enter → تحتاج بوابة مفتوحة
    if (path === '/admin/enter.html' || path === '/admin/enter') {
      if (!panelOpen) return notFound();
      return undefined;
    }

    // 4ب. صفحة login (index) → مسموحة دايماً
    if (PUBLIC_ADMIN_PAGES.includes(path)) {
      return undefined;
    }

    // 4ج. باقي الصفحات:
    //     لو فيه cookie → مسموح (حتى لو البوابة مقفولة)
    if (hasToken) {
      return undefined;
    }

    // 4د. مفيش cookie + البوابة مقفولة → 404 (إخفاء)
    if (!panelOpen) {
      return notFound();
    }

    // 4هـ. مفيش cookie + البوابة مفتوحة → redirect للـ login
    return Response.redirect(new URL('/admin/', request.url), 302);
  }

  // ─── 5. حماية /api?action=admin ───
  if (path === '/api') {
    const action = url.searchParams.get('action');
    if (action !== 'admin') return undefined;

    const inner = url.searchParams.get('innerAction') || '';
    const hasToken = hasSessionToken(request);

    // ✅ 5أ. Actions دايماً مسموحة (بغض النظر عن حالة البوابة)
    //  - verify/checkStatus : للتحقق من الجلسة الحالية + freeze polling
    //                          ⚠️ لا يجوز حجبها لأنها بتُستخدم للجلسات النشطة
    //  - health             : للمراقبة
    //  - initSuperAdmin     : للتهيئة الأولى
    //  - emergencyUnlock    : للطوارئ
    //  - requestPasswordChange / changePasswordWithToken / iDidntRequest
    //                        : من حالة freeze أو من البريد — لا علاقة بالبوابة
    const ALWAYS_ALLOWED_ACTIONS = [
      'verify',
      'checkStatus',
      'health',
      'initSuperAdmin',
      'emergencyUnlock',
      'requestPasswordChange',
      'changePasswordWithToken',
      'iDidntRequest'
    ];
    if (ALWAYS_ALLOWED_ACTIONS.includes(inner)) {
      return undefined;
    }

    // ✅ 5ب. عندك token صالح → مسموح (الجلسة النشطة مستمرة حتى لو البوابة مقفولة)
    if (hasToken) {
      return undefined;
    }

    // ─── من هنا: مفيش token ───

    // ✅ 5ج. Actions عامة (login, consumeLoginLink) — تحتاج البوابة مفتوحة
    if (PUBLIC_ADMIN_ACTIONS.includes(inner)) {
      if (!panelOpen) {
        return new Response(
          JSON.stringify({ success: false, error: 'panel_closed', message: 'اللوحة مقفولة مؤقتًا' }),
          { status: 404, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return undefined;
    }

    //     ب) مفيش cookie + البوابة مقفولة → 404
    if (!panelOpen) {
      return new Response(
        JSON.stringify({ success: false, error: 'panel_closed' }),
        { status: 404, headers: { 'Content-Type': 'application/json' } }
      );
    }

    //     - البوابة مفتوحة → نعدي للـ router (الـ router بيرجع 401 بنفسه)
    //     السبب: لو الـ middleware رجع 401، core.js بيعمل logout فوراً
    //             حتى لو المشكلة كانت مؤقتة (race condition / cookie issue)
    //             الـ router أذكى — بيرجع رسائل مفصّلة وبيراعي حالات الجلسة
    return undefined;
  }

  // ─── 6. الباقي → مرور عادي ───
  return undefined;
}

// ================================================================
//  ⚙️ Matcher + Runtime
//  - runtime: 'nodejs' → لتجنب تحذير Vercel (Edge runtime deprecated)
//  - matcher: المسارات اللي يشتغل عليها
// ================================================================
export const config = {
  runtime: 'nodejs',
  matcher: [
    '/admin/:path*',
    '/api',
    // H-11: public pages for OG injection
    '/',
    '/about',
    '/contact',
    '/faq',
    '/how-it-works',
    '/reg',
    '/demo-register',
    '/privacy-policy',
    '/terms-and-conditions',
    '/refund-policy',
    '/delivery-policy'
  ]
};