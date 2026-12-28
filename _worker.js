// Shared, dependency-free audit logic for Client Scout.
// Only reports issues actually observed in the fetched public page.

function assertPublicUrl(raw) {
  let u;
  try { u = new URL(raw); } catch { throw new Error("Enter a valid website URL."); }
  if (!["http:", "https:"].includes(u.protocol)) throw new Error("Only http/https websites can be audited.");
  const host = u.hostname.toLowerCase();
  const blocked = host === "localhost" || host.endsWith(".local") || host.endsWith(".internal") ||
    /^(127\.|10\.|192\.168\.|169\.254\.|0\.)/.test(host) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host) || host === "::1";
  if (blocked) throw new Error("Private or local addresses cannot be audited.");
  return u;
}

const strip = (s = "") => s.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
const pick = (html, re) => { const m = html.match(re); return m ? strip(m[1]) : ""; };

function parsePage(html, url) {
  const title = pick(html, /<title[^>]*>([\s\S]*?)<\/title>/i);
  const metaDesc = pick(html, /<meta[^>]+name=["']description["'][^>]+content=["']([^"']*)["']/i) ||
                   pick(html, /<meta[^>]+content=["']([^"']*)["'][^>]+name=["']description["']/i);
  const h1s = [...html.matchAll(/<h1[^>]*>([\s\S]*?)<\/h1>/gi)].map(m => strip(m[1])).filter(Boolean);
  const imgs = [...html.matchAll(/<img\b[^>]*>/gi)].map(m => m[0]);
  const imgsNoAlt = imgs.filter(t => !/\balt\s*=\s*["'][^"']+["']/i.test(t)).length;
  const hasSchema = /application\/ld\+json/i.test(html);
  const hasFaqSchema = /"@type"\s*:\s*"FAQPage"/i.test(html);
  const hasOg = /property=["']og:title["']/i.test(html);
  const hasViewport = /name=["']viewport["']/i.test(html);
  const isShopify = /cdn\.shopify\.com|Shopify\.theme|myshopify\.com/i.test(html);
  const isWoo = /woocommerce|wp-content\/plugins\/woocommerce/i.test(html);
  const isWordPress = /wp-content|wp-includes/i.test(html);
  const hasEmailCapture = /type=["']email["']|newsletter|subscribe/i.test(html);
  const hasContact = /mailto:|contact|whatsapp|wa\.me/i.test(html);
  const text = strip(html.replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<style[\s\S]*?<\/style>/gi, " "));
  return { url, title, metaDesc, h1s, imgCount: imgs.length, imgsNoAlt, hasSchema, hasFaqSchema,
           hasOg, hasViewport, isShopify, isWoo, isWordPress, hasEmailCapture, hasContact,
           wordCount: text ? text.split(/\s+/).length : 0 };
}

function auditPage(p, service = "") {
  const findings = [];
  const add = (severity, problem, impact, fix) => findings.push({ severity, problem, impact, fix });
  if (!p.title) add("high", "No page title found", "Search engines and AI tools have no clear headline for this page, so it is harder to rank and recommend.", "Add a keyword-rich title naming the product/service and location.");
  else if (p.title.length < 25) add("medium", `Page title is very short (${p.title.length} characters): "${p.title}"`, "A thin title wastes ranking space and tells buyers little.", "Expand the title with the main offer, benefit and location.");
  if (!p.metaDesc) add("high", "No meta description found", "Google and AI search may invent the snippet, lowering clicks from search results.", "Write a 140-160 character meta description with the offer and a call to action.");
  else if (p.metaDesc.length < 70) add("medium", "Meta description is short", "Short snippets convert fewer searchers into visitors.", "Expand it to sell the click: offer, proof, call to action.");
  if (p.h1s.length === 0) add("high", "No H1 heading found", "Visitors and search engines get no clear main message on the page.", "Add one clear H1 stating what is sold and for whom.");
  if (p.h1s.length > 1) add("low", `${p.h1s.length} H1 headings found`, "Multiple H1s dilute the page's main topic signal.", "Keep one H1 and demote the rest to H2.");
  if (!p.hasSchema) add("high", "No structured data (schema) found", "AI search tools (GEO) and Google rich results struggle to understand products, prices and reviews.", "Add Product/Organization/LocalBusiness schema with offers and reviews.");
  if (!p.hasFaqSchema) add("medium", "No FAQ schema found (AEO gap)", "The page is unlikely to be quoted in direct answers by Google or AI assistants.", "Add an FAQ section with FAQPage schema answering buyer questions.");
  if (p.imgCount > 0 && p.imgsNoAlt / p.imgCount > 0.4)
    add("medium", `${p.imgsNoAlt} of ${p.imgCount} images have no alt text`, "Images are invisible to image search and screen readers, losing traffic and accessibility.", "Add descriptive alt text to product/listing images.");
  if (!p.hasOg) add("low", "No Open Graph tags found", "Links shared on social/WhatsApp show no rich preview, reducing clicks.", "Add og:title, og:description and og:image.");
  if (!p.hasViewport) add("high", "No mobile viewport tag found", "The page may render badly on phones, where most buyers browse.", "Add a responsive viewport and check the mobile layout.");
  if (!p.hasEmailCapture) add("medium", "No email capture / newsletter form found", "Visitors who do not buy today are lost instead of being followed up.", "Add an email capture with a small incentive and follow-up flow.");
  if (!p.hasContact) add("medium", "No obvious contact route found", "Interested buyers cannot easily ask questions, so enquiries leak away.", "Add visible contact/WhatsApp details and a contact page.");
  if (p.wordCount < 250) add("medium", `Thin page content (about ${p.wordCount} words)`, "Thin pages rank poorly and give AI tools little to recommend.", "Expand with benefits, FAQs, reviews and buying guidance.");

  const weight = { high: 22, medium: 12, low: 6 };
  const score = Math.min(100, findings.reduce((s, f) => s + weight[f.severity], 0));
  const platform = p.isShopify ? "Shopify" : p.isWoo ? "WooCommerce" : p.isWordPress ? "WordPress" : "Website";
  return { platform, score, findings,
           headline: findings.length ? findings[0].problem : "No clear problem detected on this page" };
}

async function fetchPage(rawUrl) {
  const u = assertPublicUrl(rawUrl);
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 12000);
  try {
    const res = await fetch(u.toString(), { signal: ctrl.signal, redirect: "follow",
      headers: { "user-agent": "ClientScout/1.0 (+problem-first audit; respects robots via public pages only)" } });
    if (!res.ok) throw new Error(`Site returned HTTP ${res.status}.`);
    const html = (await res.text()).slice(0, 900000);
    return { html, finalUrl: res.url || u.toString() };
  } finally { clearTimeout(t); }
}

function templateMessage({ business, service, finding, sender }) {
  const who = sender || "I";
  return `Hi ${business || "there"},\n\n${who === "I" ? "I" : who} took a quick look at your page and noticed: ${finding.problem}. ` +
    `${finding.impact}\n\nI help businesses fix exactly this with ${service || "this service"} — ${finding.fix}\n\n` +
    `I attached a short proof image showing the issue on your own page. Want me to send a quick plan for fixing it?\n\nThanks`;
}

const json=(o,s=200)=>new Response(JSON.stringify(o),{status:s,headers:{"content-type":"application/json"}});
async function pageSpeed(url,key){if(!key)return null;try{
 const r=await fetch(`https://www.googleapis.com/pagespeedonline/v5/runPagespeed?strategy=mobile&category=performance&category=seo&url=${encodeURIComponent(url)}&key=${key}`);
 if(!r.ok)return null;const d=await r.json();const c=d.lighthouseResult?.categories||{};
 return{performance:Math.round((c.performance?.score??0)*100),seo:Math.round((c.seo?.score??0)*100)};}catch{return null;}}
async function apiAudit(req,env){const{url,service="",business=""}=await req.json();
 const{html,finalUrl}=await fetchPage(url);const page=parsePage(html,finalUrl);const audit=auditPage(page,service);
 const speed=await pageSpeed(finalUrl,env.GOOGLE_API_KEY);
 if(speed&&speed.performance<50)audit.findings.unshift({severity:"high",problem:`Mobile PageSpeed performance is ${speed.performance}/100`,impact:"Slow mobile pages lose buyers before the offer is even seen.",fix:"Compress images, defer heavy scripts and fix the largest contentful paint."});
 return json({business:business||page.title||new URL(finalUrl).hostname,url:finalUrl,checkedAt:new Date().toISOString(),page,audit,speed});}
async function apiScout(req,env){const{location,country="",radiusKm=10,service="",buyerType="",limit=8}=await req.json();
 if(!env.GEOAPIFY_API_KEY)return json({error:"GEOAPIFY_API_KEY is not set yet. Add it in Cloudflare Pages secrets, or use Manual website audit mode.",needsKey:"GEOAPIFY_API_KEY"},400);
 if(!location)return json({error:"Enter a city or location to scout around."},400);
 const geo=await(await fetch(`https://api.geoapify.com/v1/geocode/search?text=${encodeURIComponent(location+(country?", "+country:""))}&limit=1&apiKey=${env.GEOAPIFY_API_KEY}`)).json();
 const feat=geo.features?.[0];if(!feat)return json({error:"Location not found. Try a city name."},404);
 const[lon,lat]=feat.geometry.coordinates;
 const places=await(await fetch(`https://api.geoapify.com/v2/places?categories=commercial,service,catering,office,leisure&filter=circle:${lon},${lat},${Math.max(1,radiusKm)*1000}&bias=proximity:${lon},${lat}&limit=40&apiKey=${env.GEOAPIFY_API_KEY}`)).json();
 const candidates=(places.features||[]).map(f=>f.properties).filter(p=>p.website).slice(0,Math.min(limit,12));
 const leads=[];
 for(const c of candidates){try{const{html,finalUrl}=await fetchPage(c.website);const page=parsePage(html,finalUrl);const audit=auditPage(page,service);
  leads.push({business:c.name||page.title,url:finalUrl,address:c.formatted||"",phone:c.contact?.phone||"",platform:audit.platform,score:audit.score,findings:audit.findings,headline:audit.headline,checkedAt:new Date().toISOString(),source:"Geoapify places + website audit",buyerType,service});}catch{}}
 leads.sort((a,b)=>b.score-a.score);
 return json({location:feat.properties.formatted,candidatesChecked:candidates.length,leads,note:"Only businesses whose own website was fetched and audited are shown. Verify contact details before outreach."});}
async function apiMessage(req,env){const{business,service,finding,tone="friendly",language="English",sender=""}=await req.json();
 if(!finding?.problem)return json({error:"Pick a lead finding first."},400);
 if(!env.GEMINI_API_KEY)return json({message:templateMessage({business,service,finding,sender}),engine:"template (add GEMINI_API_KEY for AI messages)"});
 const prompt=`Write a short ${tone} outreach message in ${language} from a freelancer offering "${service}" to "${business}". Use ONLY this observed problem: ${finding.problem}. Impact: ${finding.impact}. Fix: ${finding.fix}. Mention a proof image of their own page is attached. No invented stats, no pressure, under 120 words, end with one easy question.`;
 const model=env.GEMINI_MODEL||"gemini-2.0-flash";
 const r=await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${env.GEMINI_API_KEY}`,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({contents:[{parts:[{text:prompt}]}]})});
 if(!r.ok)return json({message:templateMessage({business,service,finding,sender}),engine:"template (Gemini unavailable)"});
 const d=await r.json();const text=d.candidates?.[0]?.content?.parts?.map(p=>p.text).join("")||"";
 return json({message:text||templateMessage({business,service,finding,sender}),engine:"Gemini"});}
export default{async fetch(req,env){const u=new URL(req.url);
 try{
  if(u.pathname==="/api/health")return json({geoapify:!!env.GEOAPIFY_API_KEY,gemini:!!env.GEMINI_API_KEY,google:!!env.GOOGLE_API_KEY,supabase:!!(env.SUPABASE_URL&&env.SUPABASE_ANON_KEY),resend:!!env.RESEND_API_KEY,sending:"manual after user approval (MVP)"});
  if(u.pathname==="/api/audit"&&req.method==="POST")return await apiAudit(req,env);
  if(u.pathname==="/api/scout"&&req.method==="POST")return await apiScout(req,env);
  if(u.pathname==="/api/message"&&req.method==="POST")return await apiMessage(req,env);
 }catch(e){return json({error:e.message},400);}
 return env.ASSETS.fetch(req);}};
