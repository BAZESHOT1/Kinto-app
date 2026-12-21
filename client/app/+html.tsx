import { ScrollViewStyleReset } from 'expo-router/html';
import type { PropsWithChildren } from 'react';
import splash from '../src/web/splashList.json';

/** HTML-оболочка для web-сборки: первый кадр - акцентный фон экрана запуска
 *  (без чёрной вспышки до JS), тема применяется приложением после старта. */
export default function Root({ children }: PropsWithChildren) {
  return (
    <html lang="ru">
      <head>
        <meta charSet="utf-8" />
        <meta httpEquiv="X-UA-Compatible" content="IE=edge" />
        <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no, viewport-fit=cover, interactive-widget=resizes-content" />
        <meta name="theme-color" content="#F5A623" />
        {/* Pre-paint: первый кадр - акцентный оранжевый экрана запуска, а не
            чёрный/кремовый фон темы. Так оболочка не мигает чёрным до JS, а
            LaunchSplash стартует с того же цвета (native splash и web-шелл
            совпадают). Тема по-прежнему читается из localStorage только для
            color-scheme (цвет системных контролов), фон от неё не зависит.
            --sg-bg: тот же цвет для <body> из CSS ниже (скрипт в <head> ещё не
            видит body). */}
        <script
          dangerouslySetInnerHTML={{
            __html: `(function(){try{var t=null;try{t=localStorage.getItem('sg:theme')||localStorage.getItem('klinto:sync:sg:theme')}catch(e){}var light=t==='light'||((t!=='dark'&&t!=='light')&&window.matchMedia&&matchMedia('(prefers-color-scheme: light)').matches);var bg='#F5A623';var h=document.documentElement;h.style.backgroundColor=bg;h.style.colorScheme=light?'light':'dark';h.style.setProperty('--sg-bg',bg);var m=document.querySelector('meta[name="theme-color"]');if(m)m.setAttribute('content',bg)}catch(e){}})();`,
          }}
        />
        {/* Первый сетевой запрос после старта идёт на Hub (сессия, /me, WS):
            прогреваем DNS/TLS заранее, чтобы восстановление сессии не ждало
            установки соединения. */}
        <link rel="preconnect" href="https://hub.kintoapp.xyz" crossOrigin="" />
        <link rel="dns-prefetch" href="https://hub.kintoapp.xyz" />
        <meta
          name="description"
          content="Kinto — приватный мессенджер на рое узлов: чаты, каналы, секретные диалоги и зашифрованное медиахранилище."
        />
        <meta name="apple-mobile-web-app-capable" content="yes" />
        <meta name="apple-mobile-web-app-status-bar-style" content="black-translucent" />
        <meta name="apple-mobile-web-app-title" content="Kinto" />
        <meta name="mobile-web-app-capable" content="yes" />
        <title>Kinto</title>
        <link rel="manifest" href="/manifest.json?v=4" />
        <link rel="icon" href="/favicon.ico?v=3" sizes="any" />
        <link rel="icon" type="image/svg+xml" href="/icon.svg?v=3" />
        <link rel="apple-touch-icon" href="/apple-touch-icon.png?v=3" />
        {/* ?v=2: iOS кеширует стартовые картинки PWA по URL; без нового адреса
            установленное приложение осталось бы с тёмной обложкой. */}
        {splash.map((x) => (
          <link
            key={x.file}
            rel="apple-touch-startup-image"
            href={`${x.file}?v=2`}
            media={`(device-width: ${x.w}px) and (device-height: ${x.h}px) and (-webkit-device-pixel-ratio: ${x.dpr}) and (orientation: portrait)`}
          />
        ))}
        <link rel="icon" type="image/png" sizes="192x192" href="/icon-192.png?v=3" />
        <ScrollViewStyleReset />
        {/* Свои стили — после сброса Expo: он задаёт html,body{height:100%} и иначе отменяет высоту над клавиатурой. */}
        <style
      id="bg-root"
      dangerouslySetInnerHTML={{
        __html: `html,body{margin:0;padding:0;background:var(--sg-bg,#F5A623);height:100%;overflow:hidden;overscroll-behavior:none;-webkit-text-size-adjust:100%;text-size-adjust:100%;touch-action:manipulation}body{color:#E8F0FA;color-scheme:dark}html.full,html.full body{height:var(--full-h) !important;min-height:var(--full-h)}html.kb,html.kb body{height:var(--app-h) !important}html.kb body{position:fixed;left:0;right:0;top:var(--app-top,0px)}#scaling-root{display:none}#root{height:100%;overscroll-behavior:none;background:inherit}[style*="overflow-y: auto"],[style*="overflow-y: scroll"],[style*="overflow: auto"],[style*="overflow: scroll"]{overscroll-behavior:contain;-webkit-overflow-scrolling:touch}*,*::before,*::after{-webkit-tap-highlight-color:transparent}[role=button],[role=button] *,button,button *,[role=tab],[role=tab] *,a{-webkit-user-select:none;user-select:none;-webkit-touch-callout:none}*{scrollbar-width:none}*::-webkit-scrollbar{width:0;height:0;display:none}@media (max-width:900px),(pointer:coarse){input,textarea,select{font-size:16px !important}html,body{touch-action:manipulation}}`,
      }}
    />
      </head>
      <body>
        {children}
        <script
          dangerouslySetInnerHTML={{
            __html: `(function(){/* Устаревший бандл после деплоя: старый index.html просит
  уже удалённые хэшированные чанки - перезагружаем страницу один раз за 30 с.
  Старые ассеты при этом сохраняются деплоем, так что 404 - крайний случай. */
  try{window.addEventListener('error',function(e){var t=e&&e.target;if(!t||t.tagName!=='SCRIPT')return;var now=Date.now();var last=Number(sessionStorage.getItem('sg-chunk-reload')||0);if(now-last<30000)return;sessionStorage.setItem('sg-chunk-reload',String(now));location.reload();},true);}catch(_){}})();(function(){var d=document.documentElement;var shell=/[?&]shell=t/.test(location.search);try{if(shell)sessionStorage.setItem('sg-shell','1');else shell=sessionStorage.getItem('sg-shell')==='1'}catch(e){}window.__sgShell=shell;var standalone=function(){return navigator.standalone===true||(window.matchMedia&&matchMedia('(display-mode: standalone)').matches)};var typing=function(){var a=document.activeElement;return !!a&&(a.tagName==='INPUT'||a.tagName==='TEXTAREA'||a.isContentEditable)};var fit=function(){var h=window.innerHeight,v=window.visualViewport;var kb=!!(v&&typing()&&h-v.height*v.scale>120);if(kb){d.style.setProperty('--app-h',Math.round(v.height*v.scale)+'px');d.style.setProperty('--app-top',Math.max(0,Math.round(v.offsetTop))+'px')}d.classList.toggle('kb',kb);var full=false;if(shell&&!kb&&navigator.standalone===true&&/iPhone|iPad/.test(navigator.userAgent)){var sh=window.innerHeight>=window.innerWidth?Math.max(screen.width,screen.height):Math.min(screen.width,screen.height);var gap=sh-h;if(gap>=20&&gap<=90){d.style.setProperty('--full-h',sh+'px');full=true}}d.classList.toggle('full',full)};var r=function(){if(window.scrollX||window.scrollY)window.scrollTo(0,0);if(d.scrollTop)d.scrollTop=0;if(document.body&&document.body.scrollTop)document.body.scrollTop=0;fit()};fit();var touching=false;document.addEventListener('touchstart',function(){touching=true},{passive:true});document.addEventListener('touchend',function(){touching=false;setTimeout(r,120)},{passive:true});document.addEventListener('touchcancel',function(){touching=false},{passive:true});window.addEventListener('scroll',function(){if(!touching)r()},{passive:true});window.addEventListener('resize',r);window.addEventListener('orientationchange',function(){setTimeout(r,200)});window.addEventListener('pageshow',function(){setTimeout(r,50)});document.addEventListener('visibilitychange',function(){setTimeout(r,100)});document.addEventListener('focusout',function(){setTimeout(r,60)});document.addEventListener('focusin',function(){setTimeout(r,120);setTimeout(r,400)});if(window.visualViewport){window.visualViewport.addEventListener('resize',r);window.visualViewport.addEventListener('scroll',fit)}var scr=function(n){while(n&&n!==document.body&&n.nodeType===1){var o=getComputedStyle(n).overflowY;if((o==='auto'||o==='scroll')&&n.scrollHeight>n.clientHeight+2)return n;n=n.parentElement}return null};var sc=null,sy=0,st=0,stall=0,manual=false;var big=function(){var best=null,ba=0,ds=document.querySelectorAll('div');for(var i=0;i<ds.length;i++){var d=ds[i];if(d.clientHeight<200||d.scrollHeight<=d.clientHeight+2)continue;var o=getComputedStyle(d).overflowY;if(o!=='auto'&&o!=='scroll')continue;var r=d.getBoundingClientRect();if(r.bottom<=0||r.top>=innerHeight)continue;var ar=d.clientHeight*d.clientWidth;if(ar>ba){ba=ar;best=d}}return best};document.addEventListener('touchstart',function(ev){sc=null;manual=false;stall=0;var t0=ev.touches[0];if(!t0||ev.touches.length!==1)return;var tg=ev.target;if(tg&&tg.closest&&tg.closest('input,textarea,select,[contenteditable]'))return;sc=scr(tg)||big();if(sc){sy=t0.clientY;st=sc.scrollTop}},{passive:true});document.addEventListener('touchmove',function(ev){if(!sc)return;var t=ev.touches[0];if(!t)return;var dy=t.clientY-sy;if(Math.abs(dy)<8)return;if(manual){sc.scrollTop=st-dy;return}if(Math.abs(sc.scrollTop-st)>1){sc=null;return}stall++;if(stall>=4){manual=true;sy=t.clientY;st=sc.scrollTop}},{passive:true});document.addEventListener('touchend',function(){sc=null;manual=false},{passive:true});document.addEventListener('touchcancel',function(){sc=null;manual=false},{passive:true});document.addEventListener('touchstart',function(ev){var n=scr(ev.target);if(!n)return;if(!n.__oc){n.__oc=1;n.style.overscrollBehaviorY='contain';n.style.webkitOverflowScrolling='touch'}var max=n.scrollHeight-n.clientHeight;if(n.scrollTop<=0)n.scrollTop=1;else if(n.scrollTop>=max)n.scrollTop=max-1},{passive:true});var taps=[];var box=null;var probe=function(p){var e=document.createElement('div');e.style.cssText='position:fixed;visibility:hidden;'+p+':env(safe-area-inset-'+p+')';document.body.appendChild(e);var v=parseFloat(getComputedStyle(e)['padding'+p[0].toUpperCase()+p.slice(1)]);e.remove();return v};document.addEventListener('touchstart',function(ev){var t=ev.touches[0];if(!t||t.clientX>70||t.clientY>70)return;var n=Date.now();taps=taps.filter(function(x){return n-x<2500});taps.push(n);if(taps.length>=5){taps=[];if(box){box.remove();box=null;return}box=document.createElement('pre');box.style.cssText='position:fixed;left:8px;right:8px;bottom:140px;z-index:99999;background:rgba(0,0,0,.85);color:#7CFC00;font:11px/1.35 monospace;padding:8px;border-radius:8px;white-space:pre-wrap';var rows=function(){var b=document.body.getBoundingClientRect();var rt=document.getElementById('root');var r=rt?rt.getBoundingClientRect():{top:0,bottom:0};var vv=window.visualViewport;box.textContent=['innerH '+innerHeight+' innerW '+innerWidth,'screen '+screen.width+'x'+screen.height,'visualVP '+(vv?Math.round(vv.height)+'+'+Math.round(vv.offsetTop):'-'),'standalone '+standalone(),'shell '+shell,'app-h '+d.style.getPropertyValue('--app-h'),'inset t'+probe('top')+' b'+probe('bottom'),'body top '+Math.round(b.top)+' bottom '+Math.round(b.bottom),'root top '+Math.round(r.top)+' bottom '+Math.round(r.bottom),'scrollY '+scrollY].join('\\n')};rows();document.body.appendChild(box);setInterval(function(){if(box)rows()},1000)}},{passive:true});})();`,
          }}
        />
      </body>
    </html>
  );
}
