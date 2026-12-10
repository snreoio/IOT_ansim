import type { Metadata, Viewport } from "next";
import "pretendard/dist/web/variable/pretendardvariable-dynamic-subset.css";
import "./globals.css";

export const metadata: Metadata = {
  title: "안심길 - 실시간 안심 귀갓길",
  description: "CCTV·보안등·비상벨과 서울 IoT 센서(S-DoT) 실시간 데이터로 계산하는 귀갓길 안전점수",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

// 첫 화면이 그려지기 전에 테마를 정해 밝은 화면이 번쩍이지 않게 한다 (팀 FE의 theme-init.js와 같은 규칙).
// 저장한 값(밝게·어둡게)이 우선, 자동이면 기기 설정이 어둡게이거나 밤 19시~아침 6시(한국 시각)면 어둡게.
// SafetyMap.tsx의 resolveDark와 규칙이 같아야 한다.
const THEME_INIT = `(function(){var m='auto';try{var s=localStorage.getItem('ansim.theme.v1');if(s==='light'||s==='dark')m=s}catch(e){}
var d=m==='dark';if(m==='auto'){var h=(new Date().getUTCHours()+9)%24;d=(window.matchMedia&&matchMedia('(prefers-color-scheme: dark)').matches)||h>=19||h<6}
var t=d?'dark':'light';document.documentElement.setAttribute('data-theme',t);document.documentElement.style.colorScheme=t})()`;

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="ko" className="h-full antialiased" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT }} />
      </head>
      <body className="min-h-full flex flex-col">{children}</body>
    </html>
  );
}
