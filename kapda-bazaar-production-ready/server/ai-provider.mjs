/**
 * Kapda Bazaar Unified AI Provider Module
 * Supports Google Gemini API, Vercel AI Gateway (AI_GATEWAY_API_KEY / VERCEL_OIDC_TOKEN),
 * and OpenAI Chat Completions with grounded fallback to deterministic textile domain rules.
 */

const DEFAULT_GEMINI_MODEL = 'gemini-2.5-flash';
const DEFAULT_GATEWAY_MODEL = 'google/gemini-2.5-flash';
const DEFAULT_OPENAI_MODEL = 'gpt-4o-mini';

function detectProviderConfig() {
  const geminiKey =
    (process.env.GEMINI_API_KEY || process.env.GOOGLE_GENERATIVE_AI_API_KEY || '').trim();
  if (geminiKey) {
    return {
      configured: true,
      source: 'gemini',
      provider: 'Google Gemini API',
      model: (process.env.GEMINI_MODEL || DEFAULT_GEMINI_MODEL).trim(),
      apiKey: geminiKey,
    };
  }

  const gatewayKey =
    (process.env.AI_GATEWAY_API_KEY || process.env.VERCEL_OIDC_TOKEN || '').trim();
  if (gatewayKey) {
    return {
      configured: true,
      source: 'vercel_ai_gateway',
      provider: 'Vercel AI Gateway',
      model: (process.env.AI_GATEWAY_MODEL || DEFAULT_GATEWAY_MODEL).trim(),
      apiKey: gatewayKey,
    };
  }

  const openaiKey = (process.env.OPENAI_API_KEY || '').trim();
  if (openaiKey) {
    return {
      configured: true,
      source: 'openai',
      provider: 'OpenAI API',
      model: (process.env.OPENAI_MODEL || DEFAULT_OPENAI_MODEL).trim(),
      apiKey: openaiKey,
    };
  }

  return {
    configured: false,
    source: 'deterministic_fallback',
    provider: 'Kapda Bazaar Textile Rules Engine',
    model: 'textile-domain-v2',
    apiKey: '',
  };
}

/**
 * Return non-sensitive AI engine configuration capabilities.
 */
export function getAiStatus() {
  const cfg = detectProviderConfig();
  return {
    configured: cfg.configured,
    source: cfg.source,
    provider: cfg.provider,
    model: cfg.model,
    capabilities: {
      chat: true,
      vision_swatch: cfg.configured,
      spec_extractor: true,
      negotiation: true,
      nl_parser: true,
    },
  };
}

function parseDataUrlImage(dataUrl) {
  if (typeof dataUrl !== 'string') return null;
  const m = dataUrl.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,([A-Za-z0-9+/=]+)$/);
  if (!m) return null;
  return { mimeType: m[1], base64: m[2] };
}

function extractJsonObject(text) {
  if (typeof text !== 'string') return null;
  const cleaned = text.trim().replace(/^```(?:json)?/i, '').replace(/```$/i, '').trim();
  try {
    return JSON.parse(cleaned);
  } catch {
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(cleaned.slice(start, end + 1));
      } catch {
        return null;
      }
    }
    return null;
  }
}

async function callOpenAiCompatible({ url, apiKey, model, systemPrompt, userText, imageDataUrl, jsonMode }) {
  const content = [];
  content.push({ type: 'text', text: userText });
  if (imageDataUrl) {
    content.push({ type: 'image_url', image_url: { url: imageDataUrl } });
  }

  const payload = {
    model,
    temperature: 0.25,
    max_tokens: 900,
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: imageDataUrl ? content : userText },
    ],
  };
  if (jsonMode) {
    payload.response_format = { type: 'json_object' };
  }

  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(22000),
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data?.error?.message || `AI gateway HTTP ${res.status}`);
  }
  return String(data?.choices?.[0]?.message?.content || '').trim();
}

async function callGemini({ apiKey, model, systemPrompt, userText, imageDataUrl, jsonMode }) {
  const parts = [{ text: userText }];
  const parsedImg = parseDataUrlImage(imageDataUrl);
  if (parsedImg) {
    parts.push({
      inline_data: {
        mime_type: parsedImg.mimeType,
        data: parsedImg.base64,
      },
    });
  }

  const payload = {
    system_instruction: { parts: [{ text: systemPrompt }] },
    contents: [{ role: 'user', parts }],
    generationConfig: {
      temperature: 0.25,
      maxOutputTokens: 900,
      ...(jsonMode ? { responseMimeType: 'application/json' } : {}),
    },
  };

  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(22000),
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data?.error?.message || `Gemini HTTP ${res.status}`);
  }
  const candidateParts = data?.candidates?.[0]?.content?.parts || [];
  return candidateParts.map((p) => p?.text || '').join('').trim();
}

async function generateModelCompletion({ systemPrompt, userText, imageDataUrl = null, jsonMode = false }) {
  const cfg = detectProviderConfig();
  if (!cfg.configured) {
    return { ok: false, fallback: true, source: cfg.source, provider: cfg.provider, model: cfg.model, text: '' };
  }

  try {
    let text = '';
    if (cfg.source === 'gemini') {
      text = await callGemini({
        apiKey: cfg.apiKey,
        model: cfg.model,
        systemPrompt,
        userText,
        imageDataUrl,
        jsonMode,
      });
    } else if (cfg.source === 'vercel_ai_gateway') {
      text = await callOpenAiCompatible({
        url: 'https://ai-gateway.vercel.sh/v1/chat/completions',
        apiKey: cfg.apiKey,
        model: cfg.model,
        systemPrompt,
        userText,
        imageDataUrl,
        jsonMode,
      });
    } else {
      text = await callOpenAiCompatible({
        url: 'https://api.openai.com/v1/chat/completions',
        apiKey: cfg.apiKey,
        model: cfg.model,
        systemPrompt,
        userText,
        imageDataUrl,
        jsonMode,
      });
    }

    if (!text) {
      return { ok: false, fallback: true, source: cfg.source, provider: cfg.provider, model: cfg.model, text: '' };
    }
    return { ok: true, fallback: false, source: cfg.source, provider: cfg.provider, model: cfg.model, text };
  } catch (err) {
    return {
      ok: false,
      fallback: true,
      source: 'deterministic_fallback',
      provider: cfg.provider,
      model: cfg.model,
      error: err instanceof Error ? err.message : 'AI provider unreachable',
      text: '',
    };
  }
}

function summarizeProductForContext(p) {
  if (!p) return null;
  return {
    product_code: p.product_code,
    product_name: p.product_name,
    parent_group: p.parent_group,
    subcategory: p.subcategory,
    composition: p.composition,
    gsm: p.gsm || null,
    yarn_count: p.yarn_count || null,
    fabric_construction: p.fabric_construction || null,
    finish: p.finish || null,
    colour: p.colour || null,
    price_per_unit: p.price_per_unit,
    moq_qty: p.moq_qty,
    moq_unit: p.moq_unit,
    lead_time_days: p.lead_time_days,
    supplier_name: p.supplier_name,
    manufacturing_location: p.manufacturing_location,
    certifications: p.certifications || [],
  };
}

/**
 * Grounded conversational AI reply for B2B textile buyers.
 */
export async function generateCopilotReply({
  prompt,
  querySpec = {},
  activeProduct = null,
  otherProduct = null,
  matches = [],
  chatHistory = [],
}) {
  const topLots = (Array.isArray(matches) ? matches : [])
    .slice(0, 6)
    .map((m) => ({
      score: m.combined_rank_score ?? m.combinedScore ?? m.score ?? null,
      ...summarizeProductForContext(m.product || m),
    }))
    .filter((x) => x && x.product_code);

  const systemPrompt = [
    'You are Kapda Bazaar AI Sourcing Copilot — an expert Indian B2B textile procurement engineer.',
    'Answer concisely, accurately, and practically (supports English and Hinglish if the user asks in Hinglish).',
    'STRICT GROUNDING RULE: ONLY state product codes, mill names, prices, GSMs, MOQs, or lead times that appear in the provided GROUNDED_CATALOG JSON.',
    'Never invent buyer reviews, stock counts, lab certificates, or private contact emails.',
    'Reply as strict JSON: {"title":"short headline","badge":"Verified Platform Data | Textile Engineering Advice | AI Comparison","body":"concise multi-sentence response with exact product codes & numbers","follow_ups":["up to 2 short suggested next questions"]}.',
  ].join(' ');

  const historySnippet = (Array.isArray(chatHistory) ? chatHistory : [])
    .slice(-4)
    .map((h) => `${h.role === 'user' ? 'Buyer' : 'AI'}: ${String(h.body || '').slice(0, 220)}`)
    .join('\n');

  const userText = [
    `ACTIVE_REQUIREMENT: ${JSON.stringify(querySpec)}`,
    `FOCUSED_PRODUCT: ${JSON.stringify(summarizeProductForContext(activeProduct))}`,
    `COMPARISON_PRODUCT: ${JSON.stringify(summarizeProductForContext(otherProduct))}`,
    `GROUNDED_CATALOG_MATCHES: ${JSON.stringify(topLots)}`,
    historySnippet ? `RECENT_HISTORY:\n${historySnippet}` : '',
    `BUYER_QUESTION: ${prompt}`,
  ]
    .filter(Boolean)
    .join('\n\n');

  const llm = await generateModelCompletion({ systemPrompt, userText, jsonMode: true });
  if (llm.ok) {
    const parsed = extractJsonObject(llm.text);
    if (parsed && parsed.body) {
      return {
        mode: 'live_llm',
        provider: llm.provider,
        model: llm.model,
        title: String(parsed.title || 'Kapda Bazaar AI Recommendation'),
        badge: String(parsed.badge || 'AI Sourcing Copilot'),
        body: String(parsed.body),
        follow_ups: Array.isArray(parsed.follow_ups) ? parsed.follow_ups.slice(0, 3).map(String) : [],
      };
    }
  }

  return {
    mode: 'deterministic_fallback',
    provider: llm.provider,
    model: llm.model,
    fallback: true,
    error: llm.error || null,
  };
}

/**
 * Parse natural language procurement text into structured Kapda Bazaar search/matching specs.
 */
export async function parseNaturalLanguageRequirementWithAi(rawText, deterministicParsed = {}) {
  const systemPrompt = [
    'Convert natural-language B2B textile procurement requests into strict JSON specs.',
    'Valid category values: "Single Jersey Knit", "Combed Cotton Yarn", "Poplin / Shirting Fabric", "Indigo Rope-Dyed Denim", "Organic Cotton", "French Terry / Fleece", "Polyester Filament (FDY / DTY / POY)", "Twill / Drill Fabric", "Grey / Greige Fabric", "Dyed Fabric", "Technical / Industrial Fabric".',
    'Reply ONLY with JSON matching:',
    '{"category":"...","material":"...","composition":"...","gsm":number|null,"finish":"...","yarn_count":"...","width_min":number|null,"quantity":number,"unit":"kg|meters|tons","max_price":number|null,"location":"ALL or city name","confirmed_fields":[string],"inferred_fields":[string],"ambiguous_fields":[string]}',
  ].join(' ');

  const userText = `REQUEST_TEXT: "${String(rawText || '').trim()}"\nBASELINE_HEURISTIC: ${JSON.stringify(deterministicParsed)}`;
  const llm = await generateModelCompletion({ systemPrompt, userText, jsonMode: true });
  if (llm.ok) {
    const parsed = extractJsonObject(llm.text);
    if (parsed && parsed.category) {
      return {
        mode: 'live_llm',
        provider: llm.provider,
        model: llm.model,
        parsed,
      };
    }
  }
  return {
    mode: 'deterministic_fallback',
    provider: llm.provider,
    model: llm.model,
    parsed: deterministicParsed,
  };
}

/**
 * Analyze a textile swatch/yarn/fabric photo using multimodal vision (with pixel heuristic fallback).
 */
export async function analyzeTextileImageWithAi({
  imageDataUrl = null,
  filename = '',
  presetHint = '',
  pixelStats = null,
  categories = [],
}) {
  const validCategories = Array.from(new Set(categories)).slice(0, 30);
  const systemPrompt = [
    'You are an expert B2B textile fabric & yarn inspection AI.',
    'Inspect the uploaded textile swatch/cone/roll image carefully.',
    'Identify only visible surface traits (knit/weave structure, yarn package type, approximate shade, visual sheen, estimated category).',
    'IMPORTANT HONESTY RULE: Clearly warn that visual inspection NEVER definitively proves exact fibre content %, exact GSM, or ISO/ASTM lab certification — physical counter-sample testing is mandatory.',
    'Reply ONLY as JSON: {"detected_category":"Knitted Fabric|Woven Fabric|Cotton Yarn|Polyester Yarn|Denim|Grey Cotton Fabric|Reactive Dyed Fabric|Printed Fabric|Technical Textile","suggested_sourcing_category":"Single Jersey Knit|Combed Cotton Yarn|Poplin / Shirting Fabric|Indigo Rope-Dyed Denim|French Terry / Fleece|Twill / Drill Fabric|Grey / Greige Fabric|Dyed Fabric|Technical / Industrial Fabric","estimated_composition":"string","estimated_gsm":number|null,"estimated_finish":"string","shade_family":"string","surface_notes":"string","confidence_label":"High Visual Match|Moderate Visual Estimate|Low — Verify Sample"}',
  ].join(' ');

  const userText = [
    `FILENAME: ${filename || 'uploaded-swatch.jpg'}`,
    presetHint ? `REFERENCE_HINT: ${presetHint}` : '',
    pixelStats ? `CLIENT_PIXEL_COLOR_METRICS: ${JSON.stringify(pixelStats)}` : '',
    validCategories.length ? `CATALOG_SUBCATEGORIES: ${validCategories.join(', ')}` : '',
  ]
    .filter(Boolean)
    .join('\n');

  if (imageDataUrl) {
    const llm = await generateModelCompletion({
      systemPrompt,
      userText,
      imageDataUrl,
      jsonMode: true,
    });
    if (llm.ok) {
      const parsed = extractJsonObject(llm.text);
      if (parsed && parsed.detected_category) {
        return {
          mode: 'live_llm',
          provider: llm.provider,
          model: llm.model,
          analysis: parsed,
        };
      }
    }
  }

  // Grounded visual-telemetry heuristic fallback when no Vision API key is set
  const hint = `${filename} ${presetHint}`.toLowerCase();
  const avgR = Number(pixelStats?.avgR ?? 180);
  const avgG = Number(pixelStats?.avgG ?? 180);
  const avgB = Number(pixelStats?.avgB ?? 185);
  const brightness = Math.round((avgR + avgG + avgB) / 3);
  const textureScore = Number(pixelStats?.contrast ?? 24);

  let detectedCategory = 'Knitted Fabric';
  let suggestedSourcingCategory = 'Single Jersey Knit';
  let estimatedGsm = 180;
  let estimatedFinish = 'Reactive Dyed';
  let estComp = '100% Cotton';
  let notes = 'Visual structure estimate based on image swatch contrast and tonal profile.';

  if (hint.includes('denim') || (avgB > avgR + 22 && avgB > avgG + 10 && textureScore > 25)) {
    detectedCategory = 'Denim';
    suggestedSourcingCategory = 'Indigo Rope-Dyed Denim';
    estimatedGsm = 360;
    estimatedFinish = 'Enzyme Washed / Rope-Dyed';
    estComp = '98% Cotton 2% Elastane';
    notes = 'Diagonal twill / deep indigo warp contrast detected visually (~320–400 GSM estimate).';
  } else if (hint.includes('yarn') || hint.includes('cone') || hint.includes('spool')) {
    detectedCategory = 'Cotton Yarn';
    suggestedSourcingCategory = 'Combed Cotton Yarn';
    estimatedGsm = null;
    estimatedFinish = 'Waxed Cones';
    notes = 'Conical package / filament geometry indicated by filename/swatch profile.';
  } else if (hint.includes('poplin') || hint.includes('shirt') || hint.includes('twill') || hint.includes('linen')) {
    detectedCategory = 'Woven Fabric';
    suggestedSourcingCategory = hint.includes('twill') ? 'Twill / Drill Fabric' : 'Poplin / Shirting Fabric';
    estimatedGsm = hint.includes('twill') ? 240 : 135;
    estimatedFinish = 'Mercerized';
    notes = 'Balanced woven plain/twill appearance detected from swatch metadata & surface profile.';
  } else if (brightness < 65 && textureScore > 28) {
    notes = 'Dark-dyed knit or dense weave with pronounced surface rib/wale depth.';
  }

  let shadeFamily = 'Natural / Neutral';
  if (brightness < 55) shadeFamily = 'Jet Black / Deep Charcoal';
  else if (brightness > 215) shadeFamily = 'Optical White / Ecru Ivory';
  else if (avgB > avgR + 20) shadeFamily = 'Navy / Indigo Blue';
  else if (avgR > avgG + 25 && avgR > avgB + 25) shadeFamily = 'Burgundy / Terracotta Red';
  else if (avgG > avgR + 12 && avgG > avgB + 10) shadeFamily = 'Olive / Forest Green';

  return {
    mode: 'deterministic_fallback',
    provider: 'Visual Color & Texture Heuristic',
    model: 'swatch-telemetry-v1',
    analysis: {
      detected_category: detectedCategory,
      suggested_sourcing_category: suggestedSourcingCategory,
      estimated_composition: estComp,
      estimated_gsm: estimatedGsm,
      estimated_finish: estimatedFinish,
      shade_family: shadeFamily,
      surface_notes: `${notes} Dominant colour tone analyzed: ${shadeFamily} (avg luminance ${brightness}/255).`,
      confidence_label: 'Visual Telemetry Estimate — Verify Physical Counter-Sample',
    },
  };
}

/**
 * Extract structured B2B textile RFQ specifications from pasted spec sheets / CSV / TXT.
 */
export async function extractSpecDocumentWithAi({ documentText = '', filename = '' }) {
  const txt = String(documentText || '').trim().slice(0, 12000);
  if (!txt) {
    return {
      ok: false,
      error: 'Please upload a spec file (.txt/.csv) or paste technical specification text to extract fields.',
    };
  }

  const systemPrompt = [
    'Extract B2B textile procurement specifications from this document/BOM/spec sheet.',
    'Reply ONLY with strict JSON:',
    '{"product_name":"...","composition":"...","construction":"...","gsm":number|null,"width_inches":number|null,"finish":"...","colour":"...","quantity":number|null,"target_price":number|null,"delivery_city":"...","required_days":number|null,"qa_requirements":"...","doc_requirements":"..."}',
  ].join(' ');

  const llm = await generateModelCompletion({
    systemPrompt,
    userText: `FILENAME: ${filename || 'spec-sheet.txt'}\nDOCUMENT_CONTENT:\n${txt}`,
    jsonMode: true,
  });

  if (llm.ok) {
    const parsed = extractJsonObject(llm.text);
    if (parsed && (parsed.product_name || parsed.composition)) {
      return {
        ok: true,
        mode: 'live_llm',
        provider: llm.provider,
        model: llm.model,
        extracted: parsed,
      };
    }
  }

  // Deterministic spec parser fallback
  const low = txt.toLowerCase();
  const gsmM = low.match(/(\d{2,3})\s*gsm/);
  const widthM = low.match(/(\d{2,3})\s*(?:inch|inches|")/);
  const qtyM = low.match(/(\d[\d,]*)\s*(?:kg|kgs|meters|mtrs|m)\b/);
  const priceM = low.match(/(?:₹|rs\.?|inr|budget|target)\s*₹?\s*(\d{2,5})/i);
  const compM = txt.match(/(\d+%\s*[a-zA-Z\s/+%-]{3,40})/);
  const firstLine = txt.split(/\r?\n/).find((l) => l.trim().length > 4)?.trim() || 'Extracted Textile Lot';

  return {
    ok: true,
    mode: 'deterministic_fallback',
    provider: llm.provider,
    model: llm.model,
    extracted: {
      product_name: firstLine.slice(0, 80),
      composition: compM ? compM[1].trim() : (low.includes('cotton') ? '100% Cotton' : ''),
      construction: low.includes('jersey') ? 'Single Jersey Knit' : (low.includes('twill') ? '3/1 Twill Weave' : (low.includes('poplin') ? '1/1 Plain Poplin' : '')),
      gsm: gsmM ? Number(gsmM[1]) : null,
      width_inches: widthM ? Number(widthM[1]) : null,
      finish: low.includes('bio') ? 'Bio-Washed' : (low.includes('mercer') ? 'Mercerized' : (low.includes('dyed') ? 'Reactive Dyed' : '')),
      colour: '',
      quantity: qtyM ? Number(qtyM[1].replace(/,/g, '')) : null,
      target_price: priceM ? Number(priceM[1]) : null,
      delivery_city: '',
      required_days: 14,
      qa_requirements: 'ASTM D5430 4-Point Inspection, GSM & Shrinkage Verification',
      doc_requirements: 'Mill Test Report, Packing List & GST Tax Invoice',
    },
  };
}

/**
 * Generate a data-grounded commercial negotiation counter-offer message.
 */
export async function draftNegotiationWithAi({
  quote = {},
  rfq = {},
  landedCost = {},
  tone = 'professional',
  customInstruction = '',
}) {
  const qty = Number(rfq?.required_qty || rfq?.quantity || quote?.moq_qty || 1000);
  const unit = rfq?.unit || 'kg';
  const offered = Number(quote?.offered_price || 0);
  const targetRate = Math.min(Number(rfq?.target_price || offered), Math.round(offered * 0.95));

  const systemPrompt = [
    'Draft a concise, persuasive B2B textile commercial negotiation message from a Buyer to a Mill Seller.',
    'Use the exact quote number, RFQ number, offered price, target counter-offer price, lead time, and QA terms provided.',
    `Requested tone: ${tone}. Keep it strictly business-ready in 3-5 sentences.`,
  ].join(' ');

  const userText = [
    `QUOTE: ${JSON.stringify({ quote_number: quote.quote_number, seller_company: quote.seller_company, offered_price: offered, lead_time_days: quote.lead_time_days, payment_terms: quote.payment_terms })}`,
    `RFQ: ${JSON.stringify({ rfq_number: rfq.rfq_number, title: rfq.title, qty, unit, target_price: rfq.target_price, required_days: rfq.required_days })}`,
    `LANDED_ESTIMATE: ₹${landedCost?.effectivePerUnit || landedCost?.landedPerUnit || offered}/${unit}`,
    `COUNTER_TARGET: ₹${targetRate}/${unit}`,
    customInstruction ? `BUYER_NOTE: ${customInstruction}` : '',
  ]
    .filter(Boolean)
    .join('\n');

  const llm = await generateModelCompletion({ systemPrompt, userText, jsonMode: false });
  if (llm.ok && llm.text) {
    return {
      ok: true,
      mode: 'live_llm',
      provider: llm.provider,
      model: llm.model,
      draft: llm.text,
      target_rate: targetRate,
    };
  }

  const draft =
    tone === 'hinglish'
      ? `Namaste ${quote.seller_company || 'Team'}, hum ${formatNum(qty)} ${unit} ke liye aapka quote ${quote.quote_number || ''} (${rfq.rfq_number || 'RFQ'}) review kar rahe hain. Aapka ex-mill rate ₹${offered}/${unit} (est. landed ₹${landedCost?.effectivePerUnit || offered}/${unit}) thoda high hai — agar aap ₹${targetRate}/${unit} par confirm karein aur ${rfq.required_days || quote.lead_time_days || 10} days me guaranteed dispatch plus 4-Point QA report de sakein, toh hum turant PO release karne ke liye ready hain.`
      : `Dear ${quote.seller_company || 'Mill Team'}, we are reviewing quotations for ${formatNum(qty)} ${unit} under ${rfq.rfq_number || 'our bulk RFQ'}. Your quoted ex-mill rate of ₹${offered}/${unit} (Est. Landed ₹${landedCost?.effectivePerUnit || offered}/${unit}, ${quote.lead_time_days || 10}-day SLA) is slightly above our project benchmark of ₹${targetRate}/${unit}. If you can revise pricing toward ₹${targetRate}/${unit} with guaranteed ${rfq.required_days || quote.lead_time_days || 10}-day dispatch and ASTM D5430 4-Point QA certification, we can proceed directly to PO issuance.`;

  return {
    ok: true,
    mode: 'deterministic_fallback',
    provider: llm.provider,
    model: llm.model,
    draft,
    target_rate: targetRate,
  };
}

function formatNum(v) {
  return Number(v || 0).toLocaleString('en-IN');
}
