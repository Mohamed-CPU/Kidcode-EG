// ================================================================
//  api/analyze-face.js - وكيل Vercel لتحليل صورة الوجه
//  🔒 C-8: Auth (IP rate limit) + Size limit + API key in header
// ================================================================

import { supabaseAdmin } from '../lib/supabase.js';
import { TABLES } from '../lib/db/tables.js';

const VISION_API_KEY = process.env.VISION_API_KEY;

// 🔒 C-8: Rate limit — 10 طلبات / ساعة لكل IP
const RATE_LIMIT_MAX = 10;
const RATE_LIMIT_WINDOW_MS = 60 * 60 * 1000; // 1 hour
const RATE_LIMIT_LOCK_MS = 60 * 60 * 1000;   // 1 hour lock

// 🔒 C-8: Size limit — max 4MB base64 (~3MB image)
const MAX_BASE64_SIZE = 4000000;

// 🔒 C-8: Origin check (defense in depth)
const ALLOWED_ORIGINS = [
    'https://www.kidcode-eg.com',
    'https://kidcode-eg.com',
    'http://localhost',
    'http://127.0.0.1'
];

// ============================================================
//  🔒 C-8: Rate limit check (Supabase-based)
// ============================================================
async function checkRateLimit(ip) {
    const now = Date.now();

    try {
        // 1. جلب سجل IP
        const { data, error } = await supabaseAdmin
            .from(TABLES.FACE_ANALYSIS_ATTEMPTS)
            .select('*')
            .eq('ip', ip)
            .maybeSingle();

        if (error && error.code !== 'PGRST116') {
            console.error('⚠️ [checkRateLimit] read error:', error.message);
            // Fail open — لو الـ DB مشكلة، نسمح (بدل ما نوقف الخدمة)
            return { allowed: true };
        }

        // 2. لو مقفول
        if (data && data.locked_until) {
            const lockedUntil = new Date(data.locked_until).getTime();
            if (now < lockedUntil) {
                const remainingMin = Math.ceil((lockedUntil - now) / 60000);
                return {
                    allowed: false,
                    message: 'تم تجاوز الحد المسموح. حاول بعد ' + remainingMin + ' دقيقة.'
                };
            }
            // القفل انتهى → صفّر
            await supabaseAdmin
                .from(TABLES.FACE_ANALYSIS_ATTEMPTS)
                .delete()
                .eq('ip', ip);
            return { allowed: true };
        }

        // 3. لو مفيش سجل → أول طلب
        if (!data) {
            await supabaseAdmin
                .from(TABLES.FACE_ANALYSIS_ATTEMPTS)
                .insert({
                    ip,
                    attempt_count: 1,
                    first_attempt_at: new Date(now).toISOString(),
                    last_attempt_at: new Date(now).toISOString(),
                    locked_until: null
                });
            return { allowed: true };
        }

        // 4. في النافذة الزمنية؟
        const firstAt = new Date(data.first_attempt_at).getTime();
        const windowExpired = (now - firstAt) > RATE_LIMIT_WINDOW_MS;

        if (windowExpired) {
            // صفّر وابدأ من جديد
            await supabaseAdmin
                .from(TABLES.FACE_ANALYSIS_ATTEMPTS)
                .update({
                    attempt_count: 1,
                    first_attempt_at: new Date(now).toISOString(),
                    last_attempt_at: new Date(now).toISOString(),
                    locked_until: null
                })
                .eq('ip', ip);
            return { allowed: true };
        }

        // 5. زوّد العدّاد
        const newCount = (parseInt(data.attempt_count) || 0) + 1;
        const shouldLock = newCount > RATE_LIMIT_MAX;

        await supabaseAdmin
            .from(TABLES.FACE_ANALYSIS_ATTEMPTS)
            .update({
                attempt_count: newCount,
                last_attempt_at: new Date(now).toISOString(),
                locked_until: shouldLock
                    ? new Date(now + RATE_LIMIT_LOCK_MS).toISOString()
                    : null
            })
            .eq('ip', ip);

        if (shouldLock) {
            return {
                allowed: false,
                message: 'تم تجاوز الحد المسموح. حاول بعد ساعة.'
            };
        }

        return { allowed: true };

    } catch (err) {
        console.error('⚠️ [checkRateLimit] exception:', err.message);
        // Fail open
        return { allowed: true };
    }
}

// ============================================================
//  استخراج IP
// ============================================================
function extractIP(req) {
    const xff = req.headers['x-forwarded-for'] || '';
    if (xff) return xff.split(',')[0].trim();
    return req.headers['x-real-ip'] || req.socket?.remoteAddress || 'unknown';
}

// ============================================================
//  🚀 Handler
// ============================================================
export default async function handler(req, res) {
    // 1. CORS — 🔒 C-8: origin محدد بدل wildcard
    const origin = req.headers.origin || '';
    const allowedOrigin = ALLOWED_ORIGINS.find(a => origin.startsWith(a)) || ALLOWED_ORIGINS[0];

    res.setHeader('Access-Control-Allow-Origin', allowedOrigin);
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

    if (req.method === 'OPTIONS') {
        return res.status(200).end();
    }

    if (req.method !== 'POST') {
        return res.status(405).json({ success: false, error: 'method_not_allowed' });
    }

    try {
        // 🔒 C-8: Origin check (defense in depth — log warning لو مش معروف)
        if (origin && !ALLOWED_ORIGINS.some(a => origin.startsWith(a))) {
            console.warn(`⚠️ [analyze-face] Unknown origin: ${origin}`);
            // لا نرفض — rate limit هي الحماية الفعلية
        }

        // 🔒 C-8: Rate limit per IP
        const ip = extractIP(req);
        const rateCheck = await checkRateLimit(ip);

        if (!rateCheck.allowed) {
            console.warn(`🚫 [analyze-face] Rate limited IP: ${ip}`);
            return res.status(429).json({
                success: false,
                error: 'rate_limited',
                message: rateCheck.message
            });
        }

        // 🔒 C-8: تحقق من وجود المفتاح
        if (!VISION_API_KEY) {
            console.error('❌ [analyze-face] VISION_API_KEY missing');
            return res.status(500).json({
                success: false,
                error: 'server_misconfigured'
            });
        }

        const { image } = req.body || {};

        if (!image || typeof image !== 'string') {
            return res.status(400).json({ success: false, error: 'missing_image' });
        }

        // 2. تنظيف الـ Base64
        let cleanBase64 = image;
        if (image.includes(',')) {
            cleanBase64 = image.split(',')[1];
        }

        // 🔒 C-8: Size limit
        if (cleanBase64.length > MAX_BASE64_SIZE) {
            console.warn(`🚫 [analyze-face] Payload too large: ${cleanBase64.length} chars`);
            return res.status(413).json({
                success: false,
                error: 'image_too_large',
                message: 'الصورة كبيرة جداً — الحد الأقصى 3 ميجابايت'
            });
        }

        // 3. استدعاء Google Cloud Vision API — 🔒 C-8: key in header
        const url = 'https://vision.googleapis.com/v1/images:annotate';

        const payload = {
            requests: [{
                image: { content: cleanBase64 },
                features: [{ type: 'FACE_DETECTION', maxResults: 10 }]
            }]
        };

        // 🔒 C-8: Timeout 15s
        const abortController = new AbortController();
        const timeoutId = setTimeout(() => abortController.abort(), 15000);

        let response;
        try {
            response = await fetch(url, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'x-goog-api-key': VISION_API_KEY
                },
                body: JSON.stringify(payload),
                signal: abortController.signal
            });
        } catch (err) {
            clearTimeout(timeoutId);
            if (err.name === 'AbortError') {
                return res.status(504).json({
                    success: false,
                    error: 'vision_timeout',
                    message: 'انتهت مهلة الاتصال بخدمة تحليل الصور'
                });
            }
            throw err;
        } finally {
            clearTimeout(timeoutId);
        }

        const data = await response.json();

        // 4. التحقق من الاستجابة — 🔒 C-8: بدون details leak
        if (!response.ok) {
            console.error('❌ Vision API error:', { status: response.status, message: data?.error?.message });
            return res.status(response.status).json({
                success: false,
                error: 'vision_api_error',
                message: 'تعذر تحليل الصورة حالياً. حاول مرة أخرى.'
            });
        }

        // 5. استخراج معلومات الوجوه
        const faceAnnotations = data.responses?.[0]?.faceAnnotations || [];
        const faceCount = faceAnnotations.length;

        // 6. إذا لم يكن هناك وجوه
        if (faceCount === 0) {
            return res.status(200).json({
                success: false,
                error: 'no_face_detected',
                faceCount: 0,
                detectionConfidence: 0
            });
        }

        // 7. تحليل الوجه الأول
        const face = faceAnnotations[0];

        // 8. استخراج مربع الوجه
        const vertices = face.boundingPoly?.vertices || [];
        let faceBoundingBox = { x: 0, y: 0, width: 0, height: 0 };
        if (vertices.length === 4) {
            const xs = vertices.map(v => v.x);
            const ys = vertices.map(v => v.y);
            const minX = Math.min(...xs);
            const maxX = Math.max(...xs);
            const minY = Math.min(...ys);
            const maxY = Math.max(...ys);
            faceBoundingBox = {
                x: minX,
                y: minY,
                width: maxX - minX,
                height: maxY - minY
            };
        }

        // 9. إرجاع جميع البيانات
        return res.status(200).json({
            success: true,
            faceCount: faceCount,
            detectionConfidence: face.detectionConfidence || 0,
            landmarkingConfidence: face.landmarkingConfidence || 0,
            rollAngle: face.rollAngle || 0,
            panAngle: face.panAngle || 0,
            tiltAngle: face.tiltAngle || 0,
            blurredLikelihood: face.blurredLikelihood || 'UNKNOWN',
            headwearLikelihood: face.headwearLikelihood || 'UNKNOWN',
            underExposedLikelihood: face.underExposedLikelihood || 'UNKNOWN',
            faceBoundingBox: faceBoundingBox
        });

    } catch (error) {
        console.error('❌ [analyze-face] exception:', error.message);
        // 🔒 C-8: بدون details leak
        return res.status(500).json({
            success: false,
            error: 'server_error',
            message: 'حدث خطأ غير متوقع. حاول مرة أخرى.'
        });
    }
}