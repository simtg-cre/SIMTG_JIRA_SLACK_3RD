# TeamHub — Jira + Slack 통합 협업 시스템

이슈 트래킹(Jira 스타일)과 팀 메신저(Slack 스타일)를 하나로 합친 **웹 + 서버** 애플리케이션입니다.
여러 사람이 브라우저로 접속해 함께 쓰며, **관리자 / 일반 사용자 / 게스트** 역할과 **개별 권한 부여** 기능을 제공합니다.

## 빠른 시작

```bash
npm install        # 의존성 설치 (Node.js 22.13+ 필요, 24 권장)
npm start          # http://localhost:3000
```

- 처음 실행하면 `admin` 계정이 만들어지고, 초기 비밀번호는 `data/initial-admin-password.txt`에 저장됩니다.
  (`.env`에 `ADMIN_PASSWORD`를 지정하면 그 값 사용) 첫 로그인 시 비밀번호 변경이 강제됩니다. 변경 후 파일을 삭제하세요.
- 서버는 `0.0.0.0`에서 대기하므로 같은 네트워크의 팀원은 `http://<서버 IP>:3000` 으로 접속합니다 (시작 로그에 주소 표시).
- 데이터는 `data/` 폴더(SQLite DB + 업로드 파일)에 저장됩니다. **백업은 이 폴더만 복사하면 됩니다.**

### Docker

```bash
docker compose up -d --build
```

### 운영 팁
- 인터넷에 공개할 때는 Nginx/Caddy 등 리버스 프록시로 **HTTPS**를 적용하세요 (WebSocket 업그레이드 허용 필요).
- 사내 전용이라면 관리자 API(`PUT /api/admin/settings`)로 **회원가입 허용을 끄고** 관리자가 계정을 발급하세요.
- 상시 실행: `npx pm2 start server/index.js --name teamhub` 또는 Docker `restart: unless-stopped`.

## 기능

### 이슈 트래킹 (Jira 스타일)
- 프로젝트(키 기반 번호: `WEB-1`), 공개/비공개, 리드·멤버·뷰어 역할
- 이슈 유형(에픽·스토리·작업·버그·하위 작업), 상태(할 일→진행 중→검토 중→완료), 우선순위 5단계
- **칸반 보드** 드래그 앤 드롭, 필터(담당자·유형·내 이슈·검색), 컬럼 내 빠른 생성
- **백로그 & 스프린트** (생성·시작·완료, 미완료 이슈 자동 백로그 이동)
- 이슈 상세: 인라인 편집, 마크다운 설명, 댓글(@멘션), 하위 이슈 진행률, 첨부 파일, 변경 이력, 관찰자(보기)
- 리포트: 상태/담당자/유형/우선순위 분포, 14일 생성 vs 해결 추이
- 대시보드: 내 할당 이슈, 기한 초과, 최근 활동

### 메신저 (Slack 스타일)
- 공개/비공개 채널, 1:1 및 그룹 DM, 채널 둘러보기·참여·나가기·초대·보관
- 실시간 메시지(WebSocket), 입력 중 표시, 접속 상태, 읽지 않음/멘션 배지
- 스레드 답글(채널에도 보내기), 이모지 반응, 편집/삭제, 고정 메시지
- 파일·이미지 업로드(드래그/붙여넣기), 마크다운(`**굵게**`, `` `코드` ``, ```` ``` ```` 블록, 인용, 목록)
- `@아이디` 멘션 / `@channel` 전체 알림, `#채널` 링크, 자동완성

### Jira ↔ Slack 연동
- 메시지 안의 이슈 키(`DEMO-1`)가 **상태 아이콘 칩**으로 자동 링크
- 프로젝트마다 **연동 채널** — 이슈 생성·상태 변경·담당자 지정·스프린트 시작/완료를 봇이 자동 게시
- 메시지 메뉴 → **"이 메시지로 이슈 만들기"** (원본 대화 링크 보존, 스레드에 알림)
- 이슈 → **"채널에 공유"** (이슈 카드 임베드)
- 슬래시 명령: `/issue [키:] 제목`, `/status 키 상태`, `/assign 키 @아이디`, `/my`, `/topic`, `/help`

### 관리자 모드 & 권한
- **관리자 API** (`/api/admin`, 화면 없음): 개요 통계, 사용자 관리(생성·정보 수정·역할 변경·활성/비활성·비밀번호 초기화·삭제), 시스템 설정, 감사 로그
- **역할별 기본 권한 매트릭스**: 일반 사용자/게스트 역할의 권한을 스위치로 설정
- **사용자별 권한 부여/회수**: 역할 기본값 위에 개별 권한을 `부여` 또는 `회수` (실시간 반영)
- 권한 위임: 관리자가 아닌 사용자에게도 `user.manage`, `role.manage`, `audit.view` 등 관리 권한 일부를 부여 가능
  (단, 본인이 가진 권한만 부여 가능하고 관리자 계정은 건드릴 수 없음)
- 안전장치: 마지막 관리자 강등·비활성화 금지, 비활성화/비밀번호 초기화 시 기존 세션 즉시 종료
- 알림 센터 + 브라우저 데스크톱 알림, 전역 검색(Ctrl+K), 다크 모드, 모바일 레이아웃

| 권한 | 설명 | 관리자 | 일반 | 게스트 |
|---|---|:-:|:-:|:-:|
| issue.create / issue.edit | 이슈 생성 / 수정 | ✅ | ✅ | — |
| issue.delete | 이슈 삭제 | ✅ | — | — |
| comment.create | 댓글 | ✅ | ✅ | ✅ |
| project.create / project.manage_all | 프로젝트 생성 / 전체 관리 | ✅ | ✅ / — | — |
| message.post / dm.start | 메시지 / DM | ✅ | ✅ | ✅ |
| channel.create / channel.manage_all | 채널 생성 / 전체 관리 | ✅ | ✅ / — | — |
| message.delete_any | 타인 메시지 삭제 | ✅ | — | — |
| file.upload | 파일 업로드 | ✅ | ✅ | — |
| user.view_directory | 사용자 상세 정보 | ✅ | ✅ | ✅ |
| user.manage / role.manage / settings.manage / audit.view | 관리 기능 | ✅ | — | — |

(기본값이며 관리자 API `PUT /api/admin/roles/:role`로 변경 가능)

## 구조

```
server/
  index.js          Express + Socket.IO 진입점
  config.js         환경변수(.env) 로딩
  db.js             SQLite 스키마/초기 데이터 (Node 내장 node:sqlite — 네이티브 빌드 불필요)
  permissions.js    권한 정의, 역할 기본값, 프로젝트/채널 접근 판정
  auth.js           JWT 인증, 권한 미들웨어, 감사 로그
  realtime.js       실시간 이벤트·알림 헬퍼
  services.js       이슈/메시지 직렬화, Jira↔Slack 연동 로직
  routes/           auth, admin, projects, issues, channels, misc(검색·알림·파일·대시보드)
public/             빌드 없는 SPA (ES 모듈)
  js/views/         dashboard, project(보드·백로그·리포트·설정), issue, chat, admin, profile, search
```

## REST API 요약
모든 API는 `Authorization: Bearer <token>` 필요 (`/api/auth/login`, `/api/auth/register`, `/api/auth/config` 제외).

| 메서드 | 경로 | 설명 |
|---|---|---|
| POST | /api/auth/login | 로그인 → `{ token, user }` |
| GET | /api/projects · /api/projects/:id | 프로젝트 목록/상세 |
| GET/POST/PATCH/DELETE | /api/issues[/:id] | 이슈 검색·생성·수정·삭제 (`?project_id&assignee=me&status=open&q=`) |
| POST | /api/issues/:id/comments | 댓글 |
| GET/POST | /api/channels · /api/channels/:id/messages | 채널·메시지 |
| POST | /api/channels/:id/messages/:mid/issue | 메시지로 이슈 생성 |
| GET/PATCH | /api/admin/users · PUT /api/admin/users/:id/permissions | 사용자·권한 관리 |
| PUT | /api/admin/roles/:role | 역할 기본 권한 |
| GET | /api/admin/audit | 감사 로그 |
