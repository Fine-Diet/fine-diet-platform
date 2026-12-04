/**
 * Browser-tab favicon for both routers.
 *
 * The adaptive SVG carries the founder-approved geometries. A light browser
 * shows an espresso (#302A21) background with a cream (#F3F3EA) F. A dark
 * browser shows a cream background with an espresso F. The PNG and ICO
 * fallbacks use the light-browser artwork. Chrome, Firefox, and Edge honor
 * the SVG `prefers-color-scheme` rule. Safari and other WebKit browsers do not
 * (WebKit bug 309949), so the boot script swaps in the explicit PNG for
 * the active appearance and follows later appearance changes.
 *
 * Apple Touch, PWA manifest, and native app icons are intentionally not
 * part of this configuration.
 */

export const BROWSER_FAVICON = {
  adaptiveSvg: '/favicon.svg',
  lightSvg: '/favicon-light.svg',
  darkSvg: '/favicon-dark.svg',
  lightPng: '/favicon-light.png',
  darkPng: '/favicon-dark.png',
  fallbackPng: '/favicon.png',
  fallbackIco: '/favicon.ico',
} as const;

export const PAGES_ROUTER_FAVICON = BROWSER_FAVICON.adaptiveSvg;
export const APP_ROUTER_FAVICON = BROWSER_FAVICON.adaptiveSvg;

const NON_WEBKIT_BROWSER = /Chrome|Chromium|CriOS|Edg\/|EdgiOS|OPR\/|OPiOS|FxiOS|Firefox/i;

export function browserNeedsExplicitFavicon(input: {
  userAgent?: string;
  vendor?: string;
  platform?: string;
  maxTouchPoints?: number;
}): boolean {
  const userAgent = input.userAgent || '';
  const vendor = input.vendor || '';
  const iOS =
    /iP(hone|ad|od)/.test(userAgent) ||
    (input.platform === 'MacIntel' && (input.maxTouchPoints ?? 0) > 1);
  if (iOS) return true;
  if (NON_WEBKIT_BROWSER.test(userAgent)) return false;
  if (/apple/i.test(vendor)) return true;
  return /Safari/i.test(userAgent);
}

export function explicitFaviconHref(prefersDark: boolean): string {
  return prefersDark ? BROWSER_FAVICON.darkPng : BROWSER_FAVICON.lightPng;
}

/**
 * Inline boot script. Kept as a string so Pages Router and App Router emit
 * the same logic without a client bundle or extra dependency.
 */
export const ADAPTIVE_FAVICON_BOOT_SCRIPT = `(function(){
  var light=${JSON.stringify(BROWSER_FAVICON.lightPng)};
  var dark=${JSON.stringify(BROWSER_FAVICON.darkPng)};
  var ua=navigator.userAgent||"";
  var vendor=navigator.vendor||"";
  var iOS=/iP(hone|ad|od)/.test(ua)||(navigator.platform==="MacIntel"&&(navigator.maxTouchPoints||0)>1);
  var nonWebKit=/Chrome|Chromium|CriOS|Edg\\/|EdgiOS|OPR\\/|OPiOS|FxiOS|Firefox/i.test(ua);
  var needsExplicit=iOS||(!nonWebKit&&(/apple/i.test(vendor)||/Safari/i.test(ua)));
  if(!needsExplicit)return;
  var applying=false;
  function apply(){
    if(applying||!document.head)return;
    applying=true;
    try{
      var href=window.matchMedia("(prefers-color-scheme: dark)").matches?dark:light;
      var nodes=document.querySelectorAll('link[rel="icon"],link[rel="shortcut icon"]');
      var primary=null;
      for(var i=0;i<nodes.length;i++){
        if(!primary)primary=nodes[i];
        else if(nodes[i].parentNode)nodes[i].parentNode.removeChild(nodes[i]);
      }
      if(!primary){
        primary=document.createElement("link");
        primary.rel="icon";
        document.head.appendChild(primary);
      }
      if(primary.id!=="fd-adaptive-favicon")primary.id="fd-adaptive-favicon";
      if(primary.getAttribute("rel")!=="icon")primary.setAttribute("rel","icon");
      if(primary.getAttribute("type")!=="image/png")primary.setAttribute("type","image/png");
      if(primary.hasAttribute("sizes"))primary.removeAttribute("sizes");
      var current=primary.getAttribute("href")||"";
      if(current!==href&&current.indexOf(href)===-1)primary.setAttribute("href",href);
    }finally{
      applying=false;
    }
  }
  function start(){
    apply();
    var mq=window.matchMedia("(prefers-color-scheme: dark)");
    if(typeof mq.addEventListener==="function")mq.addEventListener("change",apply);
    else if(typeof mq.addListener==="function")mq.addListener(apply);
    if(typeof MutationObserver==="function"&&document.head){
      var observer=new MutationObserver(apply);
      observer.observe(document.head,{childList:true,subtree:true,attributes:true,attributeFilter:["href","rel","type"]});
    }
  }
  if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",start);
  else start();
})();`;
