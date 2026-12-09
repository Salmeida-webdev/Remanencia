const root = document.getElementById("app");
const IS_LOGIN_ENTRY = new URLSearchParams(window.location.search).get("login") === "1";
document.documentElement.classList.toggle("login-view", IS_LOGIN_ENTRY);
const DB_NAME = "remanencia-local";
const DB_VERSION = 1;
const STORE_NAMES = ["visits", "clients", "technicians", "supervisors", "queue", "meta"];
const API_BASE = (window.REMANENCIA_CONFIG && window.REMANENCIA_CONFIG.apiBase || "").replace(/\/+$/, "");
const DEMO_API_BASE = (window.REMANENCIA_CONFIG && window.REMANENCIA_CONFIG.demoApiBase || "").replace(/\/+$/, "");
const DEMO_PASSWORD = "Segundo@12";

const state = {
  role: null,
  userId: null,
  view: IS_LOGIN_ENTRY ? "login" : "landing",
  currentVisitId: null,
  visits: [],
  clients: [],
  technicians: [],
  supervisors: [],
  queue: [],
  filters: { range: "today", status: "all", priority: "all", query: "" },
  apiStatus: "checking",
  dataSource: "local",
  persistGranted: false,
  installPrompt: null,
  lastSave: "",
  token: null,
  apiBase: API_BASE,
  currentUser: null,
  remoteVisitIds: new Set(),
  managedUsers: [],
  syncing: false
};

const ICON_NAMES = new Set([
  "calendar", "map", "check", "clipboard", "cloud", "wifi", "offline", "search", "export", "plus",
  "camera", "alert", "back", "home", "list", "review", "user", "send", "spark", "building", "shield",
  "file", "sync", "checkCircle", "x", "chevron", "pin", "download", "close", "arrowUp", "tool", "route"
]);

function icon(name, extraClass) {
  const safeName = name === "clock" ? "calendar" : (ICON_NAMES.has(name) ? name : "file");
  return '<img class="icon ' + (extraClass || "") + '" src="/assets/icons/' + safeName + '.png" alt="" aria-hidden="true" draggable="false">';
}

function escapeHtml(value) {
  return String(value == null ? "" : value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function makeId(prefix) {
  const random = window.crypto && crypto.randomUUID ? crypto.randomUUID().replace(/-/g, "").slice(0, 16).toUpperCase() : String(Date.now()).slice(-8);
  return prefix + "-" + random;
}

function todayKey() {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit", day: "2-digit"
  }).formatToParts(new Date());
  const values = {};
  parts.forEach(part => { values[part.type] = part.value; });
  return values.year + "-" + values.month + "-" + values.day;
}

function dateLabel(value, options) {
  if (!value) return "Sem data";
  const parts = value.split("-");
  if (parts.length !== 3) return value;
  const date = new Date(Date.UTC(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]), 12));
  return new Intl.DateTimeFormat("pt-BR", options || { day: "2-digit", month: "short" }).format(date).replace(".", "");
}

function dateLong(value) {
  if (!value) return "Sem data";
  const parts = value.split("-");
  const date = new Date(Date.UTC(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]), 12));
  return new Intl.DateTimeFormat("pt-BR", { weekday: "long", day: "numeric", month: "long" }).format(date);
}

function getUser() {
  if (state.currentUser) return state.currentUser;
  return { id: state.userId, name: "Profissional", initials: "PR", region: "Equipe técnica" };
}

function clientFor(visit) {
  return state.clients.find(client => client.id === visit.clientId) || { name: "Cliente sem identificação", address: "Endereço não disponível", district: "", city: "", state: "", imageIndex: 0, segment: "Serviços" };
}

function technicianFor(visit) {
  return state.technicians.find(person => person.id === visit.technicianId) || { name: "Equipe de campo", initials: "EC", region: "Região não informada", color: "#5E6B72" };
}

function isOffline() {
  return navigator.onLine === false;
}

function priorityLabel(value) {
  return ({ urgente: "Urgente", alta: "Alta", normal: "Normal", baixa: "Baixa" })[value] || "Normal";
}

function priorityClass(value) {
  return ({ urgente: "urgent", alta: "high", baixa: "low" })[value] || "";
}

function statusLabel(value) {
  return ({ pendente: "Pendente", em_andamento: "Em andamento", concluida: "Concluída", com_pendencia: "Com pendência" })[value] || "Pendente";
}

function statusClass(value) {
  return ({ pendente: "pending", em_andamento: "progress", concluida: "done", com_pendencia: "issue" })[value] || "pending";
}

function statusIcon(value) {
  return ({ pendente: "clock", em_andamento: "tool", concluida: "checkCircle", com_pendencia: "alert" })[value] || "clock";
}

function reviewLabel(value) {
  return ({ aguardando: "Aguardando revisão", aprovado: "Revisado", ajuste_solicitado: "Ajuste solicitado", nao_enviado: "Ainda não enviado" })[value] || "Ainda não enviado";
}

function inspectionPosition(index) {
  const col = Number(index || 0) % 2 ? "100%" : "0%";
  const row = Math.floor(Number(index || 0) / 2);
  const rows = ["0%", "33.333%", "66.667%", "100%"];
  return "center, " + col + " " + (rows[row] || "0%");
}

function inspectionTilePosition(index) {
  return inspectionPosition(index).replace("center, ", "");
}

function evidencePosition(index) {
  const col = Number(index || 0) % 2 ? "100%" : "0%";
  const row = Math.floor(Number(index || 0) / 2) ? "100%" : "0%";
  return col + " " + row;
}

function requiredProgress(visit) {
  const items = (visit.checklist || []).filter(item => item.required !== false);
  const done = items.filter(item => !!item.answer).length;
  return { done, total: items.length, pct: items.length ? Math.round(done / items.length * 100) : 0 };
}

function visibleVisits(options) {
  const opts = options || {};
  let visits = state.role === "supervisor"
    ? state.visits.slice()
    : state.visits.filter(visit => visit.technicianId === state.userId);
  const range = opts.range || state.filters.range;
  if (range === "today") visits = visits.filter(visit => visit.scheduledDate === todayKey());
  if (range === "upcoming") visits = visits.filter(visit => visit.scheduledDate >= todayKey());
  if (state.filters.status !== "all") visits = visits.filter(visit => visit.status === state.filters.status);
  if (state.filters.priority !== "all") visits = visits.filter(visit => visit.priority === state.filters.priority);
  const search = state.filters.query.trim().toLocaleLowerCase("pt-BR");
  if (search) visits = visits.filter(visit => {
    const client = clientFor(visit);
    const tech = technicianFor(visit);
    return [visit.id, visit.title, visit.category, client.name, client.address, tech.name].join(" ").toLocaleLowerCase("pt-BR").includes(search);
  });
  return visits.sort((a, b) => (a.scheduledDate + a.time).localeCompare(b.scheduledDate + b.time));
}

function myVisits() {
  return state.role === "supervisor" ? state.visits.slice() : state.visits.filter(visit => visit.technicianId === state.userId);
}

function pendingQueueCount() {
  const visibleVisitIds = state.role === "supervisor" ? null : new Set(myVisits().map(visit => visit.id));
  return state.queue.filter(item => item.state === "aguardando" && (!visibleVisitIds || visibleVisitIds.has(item.visitId))).length;
}

function currentViewTitle() {
  return ({
    dashboard: state.role === "supervisor" ? "Visão da operação" : "Meu dia",
    visits: "Visitas atribuídas",
    supervisor: "Revisões de campo",
    queue: "Sincronização",
    detail: "Detalhes da visita",
    new: "Nova inspeção",
    users: "Acessos da equipe"
  })[state.view] || "Remanência";
}

function navButton(view, text, iconName, badge) {
  return '<button type="button" class="nav-item ' + (state.view === view ? "active" : "") + '" data-view="' + view + '">' +
    icon(iconName) + '<span>' + text + '</span>' + (badge ? '<span class="nav-badge">' + badge + "</span>" : "") + "</button>";
}

function renderLanding() {
  document.documentElement.classList.remove("login-view");
  root.innerHTML = `
    <a class="skip-link" href="#produto">Pular para o conteúdo</a>
    <div class="rl-page">
      <header class="rl-header">
        <div class="rl-container rl-nav">
          <a class="rl-brand" href="#topo" aria-label="Remanência, início">
            <img src="/assets/remanencia-logo.png" alt="Remanência">
          </a>
          <nav class="rl-links" aria-label="Navegação principal">
            <a href="#produto">Produto</a>
            <a href="#fluxo">Como funciona</a>
            <a href="#beneficios">Benefícios</a>
            <a href="#perguntas">Perguntas</a>
          </nav>
          <a class="rl-button rl-button-primary rl-nav-cta" href="/?login=1">Entrar no sistema</a>
        </div>
      </header>

      <main id="topo">
        <section class="rl-hero" id="produto">
          <div class="rl-container rl-hero-grid">
            <div class="rl-hero-copy">
              <p class="rl-eyebrow"><span></span> OPERAÇÃO TÉCNICA DE CAMPO</p>
              <h1>Visitas em ordem.<br><em>Registros no lugar.</em></h1>
              <p class="rl-lede">Organize o roteiro, registre checklists e evidências no local e acompanhe cada retorno da supervisão em um só fluxo.</p>
              <div class="rl-actions">
                <a class="rl-button rl-button-primary" href="/?login=1">Acessar o sistema</a>
                <a class="rl-button rl-button-secondary" href="#fluxo">Conhecer o fluxo</a>
              </div>
              <div class="rl-disclosure">
                <span class="rl-disclosure-icon">${icon("shield","icon-sm")}</span>
                <span>Entrada por perfil</span>
                <span class="rl-disclosure-dot"></span>
                <span>Campo e supervisão</span>
              </div>
            </div>

            <div class="rl-hero-visual">
              <div class="rl-photo-frame">
                <img src="/assets/inspection-contact-sheet.webp" alt="Equipamentos e ambientes de manutenção técnica usados nas inspeções">
                <span class="rl-photo-label">Rotina técnica, com contexto</span>
              </div>
              <article class="rl-visit-card" aria-label="Prévia de uma visita">
                <div class="rl-visit-main">
                  <span class="rl-card-icon">${icon("tool","icon-sm")}</span>
                  <div>
                    <p>VISITA EM ANDAMENTO</p>
                    <h2>Climatização</h2>
                    <span>Clínica Horizonte Sul</span>
                  </div>
                </div>
                <div class="rl-visit-progress">
                  <div><span>Checklist</span><strong>4 de 6 itens</strong></div>
                  <div class="rl-progress-track"><span></span></div>
                  <div class="rl-visit-tags"><span>${icon("camera","icon-sm")} Evidências</span><span>${icon("file","icon-sm")} Observações</span></div>
                </div>
              </article>
            </div>
          </div>
        </section>

        <section class="rl-capabilities" aria-label="Recursos do produto">
          <div class="rl-container rl-capabilities-row">
            <p>UMA ROTINA DE CAMPO MAIS CLARA</p>
            <span>${icon("calendar","icon-sm")} Visitas organizadas</span>
            <span>${icon("clipboard","icon-sm")} Checklists estruturados</span>
            <span>${icon("camera","icon-sm")} Evidências no registro</span>
            <span>${icon("review","icon-sm")} Revisão acompanhada</span>
          </div>
        </section>

        <section class="rl-section" id="fluxo">
          <div class="rl-container">
            <div class="rl-section-heading">
              <div>
                <p class="rl-eyebrow">DO CAMPO À REVISÃO</p>
                <h2>O trabalho avança.<br><em>O registro acompanha.</em></h2>
              </div>
              <p>Do planejamento da visita ao retorno da supervisão, cada informação fica no ponto certo da rotina.</p>
            </div>
            <div class="rl-flow-grid">
              <article class="rl-flow-card">
                <span class="rl-flow-icon">${icon("calendar","icon-lg")}</span>
                <p class="rl-card-index">PLANEJAMENTO</p>
                <h3>Organize as visitas</h3>
                <p>Veja local, horário, prioridade e responsável para preparar o roteiro da equipe.</p>
              </article>
              <article class="rl-flow-card rl-flow-card-featured">
                <span class="rl-flow-icon">${icon("clipboard","icon-lg")}</span>
                <p class="rl-card-index">EXECUÇÃO</p>
                <h3>Registre no local</h3>
                <p>Preencha checklists, anote observações e reúna evidências durante o atendimento.</p>
              </article>
              <article class="rl-flow-card">
                <span class="rl-flow-icon">${icon("review","icon-lg")}</span>
                <p class="rl-card-index">ACOMPANHAMENTO</p>
                <h3>Revise com contexto</h3>
                <p>Acompanhe o que foi concluído, o que pede ajuste e quais registros aguardam retorno.</p>
              </article>
            </div>
          </div>
        </section>

        <section class="rl-benefits" id="beneficios">
          <div class="rl-container rl-benefits-grid">
            <div class="rl-benefits-copy">
              <p class="rl-eyebrow">FEITA PARA A REALIDADE DO CAMPO</p>
              <h2>Quando o sinal oscila,<br><em>a equipe continua.</em></h2>
              <p>Em uma rotina externa, o trabalho continua no aparelho e as atualizações seguem para o banco quando a conexão retorna.</p>
              <div class="rl-benefit-list">
                <div><span>${icon("offline","icon-sm")}</span><p><strong>Registro no local</strong><small>Checklist, observações e evidências reunidos na visita.</small></p></div>
                <div><span>${icon("checkCircle","icon-sm")}</span><p><strong>Continuidade sem sinal</strong><small>As alterações aguardam conexão para seguir ao banco.</small></p></div>
                <div><span>${icon("review","icon-sm")}</span><p><strong>Retorno acompanhado</strong><small>Campo e supervisão acompanham o estado do registro.</small></p></div>
              </div>
            </div>
            <div class="rl-field-panel">
              <div class="rl-field-panel-top">
                <div><span class="rl-field-kicker">REGISTRO DE CAMPO</span><h3>Revisão do sistema de climatização</h3><p>Clínica Horizonte Sul · hoje, 08:30</p></div>
                <span class="rl-status-chip"><span></span> Em andamento</span>
              </div>
              <div class="rl-checklist">
                <div><span class="rl-check-mark">${icon("check","icon-sm")}</span><span>Equipamento ligado e acessível</span><strong>Conforme</strong></div>
                <div><span class="rl-check-mark">${icon("check","icon-sm")}</span><span>Filtros verificados</span><strong>Conforme</strong></div>
                <div><span class="rl-check-mark rl-check-pending">${icon("clock","icon-sm")}</span><span>Registrar observação final</span><strong>Pendente</strong></div>
              </div>
              <div class="rl-field-panel-footer"><span>${icon("cloud","icon-sm")} Sincronização protegida</span><span>Prévia do registro</span></div>
            </div>
          </div>
        </section>

        <section class="rl-faq" id="perguntas">
          <div class="rl-container rl-faq-grid">
            <div>
              <p class="rl-eyebrow">ANTES DE EXPLORAR</p>
              <h2>Uma experiência<br><em>clara desde o início.</em></h2>
              <p>Entre com sua conta e acompanhe cada registro da equipe.</p>
            </div>
            <div class="rl-faq-list">
              <details>
                <summary>Como acesso o sistema?<span>${icon("chevron","icon-sm")}</span></summary>
                <p>Use o e-mail e a senha fornecidos pelo administrador da operação.</p>
              </details>
              <details>
                <summary>Como os dados são protegidos?<span>${icon("chevron","icon-sm")}</span></summary>
                <p>O acesso exige uma conta ativa, e cada perfil vê apenas as visitas permitidas para sua função.</p>
              </details>
              <details>
                <summary>Posso continuar sem internet?<span>${icon("chevron","icon-sm")}</span></summary>
                <p>O aplicativo mantém o roteiro disponível e envia as alterações pendentes assim que a conexão volta.</p>
              </details>
            </div>
          </div>
        </section>

        <section class="rl-cta">
          <div class="rl-container rl-cta-inner">
            <div><p class="rl-eyebrow">REMANÊNCIA · OPERAÇÃO DE CAMPO</p><h2>Veja a rotina em funcionamento.</h2><p>Acesse com um perfil de campo ou supervisão.</p></div>
            <a class="rl-button rl-button-light" href="/?login=1">Entrar no sistema</a>
          </div>
        </section>
      </main>

      <footer class="rl-footer">
        <div class="rl-container rl-footer-inner">
          <a class="rl-brand rl-footer-brand" href="#topo" aria-label="Remanência, voltar ao início">
            <img src="/assets/remanencia-logo.png" alt="Remanência">
          </a>
          <div class="rl-footer-copy"><p class="rl-footer-note">Nota: registros e imagens iniciais são ilustrativos.</p><p>Desenvolvido por LMX Soluções Digitais/Segundo Almeida</p></div>
          <a href="/?login=1">Entrar no sistema</a>
        </div>
      </footer>
    </div>`;
}
function renderLogin() {
  document.documentElement.classList.add("login-view");
  const installControl = state.installPrompt
    ? '<button class="btn btn-primary btn-full install-cta" type="button" data-action="install-app">' + icon("download") + " Instalar no aparelho</button>"
    : '<p class="install-help">Para instalar, use o menu do navegador.</p>';
  const demoProfiles = DEMO_API_BASE
    ? '<div class="demo-login-profiles" role="group" aria-label="Perfis de demonstração">' +
      '<button class="demo-login-profile" type="button" data-action="demo-profile" data-email="supervisao@demo.remanencia.test" aria-pressed="false"><span class="demo-login-icon">' + icon("review") + '</span><span><strong>Supervisão</strong><small>Demonstração</small></span></button>' +
      '<button class="demo-login-profile" type="button" data-action="demo-profile" data-email="campo@demo.remanencia.test" aria-pressed="false"><span class="demo-login-icon">' + icon("tool") + '</span><span><strong>Campo</strong><small>Demonstração</small></span></button>' +
      '</div><p class="demo-access-note" id="demo-access-note" aria-live="polite">Clique em um perfil para preencher o acesso.</p>'
    : "";
  root.innerHTML = '<main class="login-screen"><div class="login-layout">' +
    '<section class="login-story" aria-label="Rotina técnica de campo"><div class="login-story-content">' +
    '<p class="login-story-kicker">ROTINA TÉCNICA DE CAMPO</p><h2>O trabalho acontece.<br>O registro acompanha.</h2>' +
    '<p>Registre cada visita com checklist, observações e evidências no mesmo contexto.</p>' +
    '<div class="login-story-points"><span>' + icon("calendar", "icon-sm") + " Visitas organizadas</span><span>" + icon("clipboard", "icon-sm") + " Checklists claros</span><span>" + icon("review", "icon-sm") + " Revisão acompanhada</span></div>" +
    '</div></section><section class="login-panel">' +
    '<div class="login-panel-head"><img class="brand-lockup" src="/assets/remanencia-logo.png" alt="Remanência"><a class="login-product-link" href="/">Voltar ao produto</a></div>' +
    '<div class="login-intro"><p class="eyebrow">ACESSO AO SISTEMA</p><h2>Entre na sua conta.</h2>' +
    '<p>Use uma conta de produção ou selecione um perfil demonstrativo.</p></div>' + demoProfiles +
    '<form class="login-form" id="login-form" autocomplete="on">' +
    '<label class="field-label" for="login-email">E-mail</label><input class="text-area" id="login-email" name="email" type="email" autocomplete="username" inputmode="email" maxlength="254" placeholder="voce@empresa.com.br" required>' +
    '<label class="field-label" for="login-password">Senha</label><input class="text-area" id="login-password" name="password" type="password" autocomplete="current-password" maxlength="128" placeholder="Digite sua senha" required>' +
    '<div class="login-error" id="login-error" role="alert" aria-live="assertive"></div>' +
    '<button class="btn btn-primary btn-full" type="submit">Entrar com segurança</button></form>' + installControl + '<p class="demo-footnote"><strong>Nota:</strong> perfis demonstrativos usam dados fictícios em um banco separado.</p>' +
    '<div class="login-credit">Desenvolvido por LMX Soluções Digitais/Segundo Almeida</div></section></div></main>';
}

function renderShell(content) {
  document.documentElement.classList.remove("login-view");
  const user = getUser();
  const offline = isOffline();
  const tech = state.role === "technician";
  const sidebarNav = tech
    ? navButton("dashboard", "Início", "home", "") + navButton("visits", "Visitas", "clipboard", "") + navButton("queue", "Sincronização", "cloud", pendingQueueCount() || "")
    : navButton("dashboard", "Visão geral", "home", "") + navButton("visits", "Visitas", "clipboard", "") + navButton("supervisor", "Revisões", "review", "") + navButton("queue", "Sincronização", "cloud", pendingQueueCount() || "") + (user.isAdmin ? navButton("users", "Acessos", "user", "") : "");
  const mobileNav = tech
    ? '<button class="' + (state.view === "dashboard" ? "active" : "") + '" data-view="dashboard">' + icon("home") + "<span>Início</span></button>" +
      '<button class="' + (state.view === "visits" || state.view === "detail" || state.view === "new" ? "active" : "") + '" data-view="visits">' + icon("clipboard") + "<span>Visitas</span></button>" +
      '<button class="' + (state.view === "queue" ? "active" : "") + '" data-view="queue">' + icon("cloud") + "<span>Sincronizar</span>" + (pendingQueueCount() ? '<span class="nav-badge">' + pendingQueueCount() + "</span>" : "") + "</button>"
    : '<button class="' + (state.view === "dashboard" ? "active" : "") + '" data-view="dashboard">' + icon("home") + "<span>Resumo</span></button>" +
      '<button class="' + (state.view === "visits" ? "active" : "") + '" data-view="visits">' + icon("clipboard") + "<span>Visitas</span></button>" +
      '<button class="' + (state.view === "supervisor" || state.view === "detail" ? "active" : "") + '" data-view="supervisor">' + icon("review") + "<span>Revisões</span></button>" +
      '<button class="' + (state.view === "queue" ? "active" : "") + '" data-view="queue">' + icon("cloud") + "<span>Sincronizar</span></button>";
  root.innerHTML = '<div class="app-shell"><aside class="sidebar">' +
    '<div class="sidebar-brand"><a href="/" aria-label="Remanência, página do produto"><img class="brand-lockup" src="/assets/remanencia-logo-light.png" alt="Remanência"></a></div>' +
    '<p class="sidebar-label">Acompanhar</p><nav class="nav-stack" aria-label="Navegação principal">' + sidebarNav + "</nav>" +
    '<div class="sidebar-bottom"><div class="offline-card"><strong>' + (offline ? "Modo sem conexão" : "Banco conectado") + '</strong><p>' + (offline ? "Alterações aguardam a conexão para serem enviadas." : "Seus registros são gravados no banco da operação.") + "</p></div>" +
    '<div class="sidebar-user"><span class="avatar">' + escapeHtml(user.initials) + '</span><span><strong>' + escapeHtml(user.name) + '</strong><small>' + (tech ? "Técnico" : "Supervisor") + "</small></span></div></div></aside>" +
    '<div class="main-area"><header class="topbar"><div class="topbar-left">' +
    '<a class="mobile-brand" href="/" aria-label="Remanência, página do produto"><img src="/assets/remanencia-logo.png" alt=""></a>' +
    '<div><p class="topbar-title">' + escapeHtml(currentViewTitle()) + '</p><p class="topbar-subtitle">' + escapeHtml(user.name) + " · " + escapeHtml(user.region) + "</p></div></div>" +
    '<div class="topbar-actions"><span class="network-pill ' + (offline ? "offline" : "") + '" title="' + (offline ? "Modo sem conexão" : "Conectividade disponível") + '"><span class="network-dot"></span>' + (offline ? "Sem conexão" : "Conectado") + "</span>" +
    (state.installPrompt ? '<button class="btn btn-quiet btn-small install-topbar" type="button" data-action="install-app">' + icon("download", "icon-sm") + " Instalar</button>" : "") +
    (user.isAdmin ? '<button class="btn-icon" type="button" data-action="manage-users" title="Acessos da equipe" aria-label="Acessos da equipe">' + icon("user") + "</button>" : "") +
    '<button class="btn-icon" type="button" data-action="logout" title="Sair da conta" aria-label="Sair da conta">' + icon("close") + "</button></div></header>" +
    '<main class="main-content">' + content + "</main>" +
    '<footer class="page-footer"><span class="footer-note"><strong>Nota:</strong> registros e imagens iniciais são ilustrativos.</span><span>Desenvolvido por LMX Soluções Digitais/Segundo Almeida</span></footer></div>' +
    '<nav class="mobile-nav ' + (tech ? "" : "supervisor") + '" aria-label="Navegação inferior">' + mobileNav + "</nav></div><div class=\"toast-region\" id=\"toast-region\" aria-live=\"assertive\"></div>";
  hydrateProtectedEvidence();
}

async function hydrateProtectedEvidence() {
  if (!state.token || isOffline()) return;
  const images = Array.from(root.querySelectorAll("img[data-evidence-id]"));
  await Promise.all(images.map(async image => {
    const id = image.dataset.evidenceId;
    if (evidenceObjectUrls.has(id)) {
      image.src = evidenceObjectUrls.get(id);
      return;
    }
    try {
      const response = await fetch((state.apiBase || API_BASE) + "/api/evidence/" + encodeURIComponent(id), {
        headers: { Authorization: "Bearer " + state.token }, cache: "no-store"
      });
      if (!response.ok) return;
      const objectUrl = URL.createObjectURL(await response.blob());
      evidenceObjectUrls.set(id, objectUrl);
      if (image.isConnected) image.src = objectUrl;
    } catch { /* a foto reaparece quando a conexão voltar */ }
  }));
}

function metricCard(label, value, note, iconName, accent) {
  return '<article class="metric-card ' + (accent ? "accent" : "") + '"><div class="metric-head"><span>' + label + '</span><span class="metric-icon">' + icon(iconName) + "</span></div>" +
    '<div><div class="metric-value">' + escapeHtml(value) + '</div><div class="metric-note">' + note + "</div></div></article>";
}

function statusPill(status) {
  return '<span class="status-chip ' + statusClass(status) + '">' + icon(statusIcon(status), "icon-sm") + escapeHtml(statusLabel(status)) + "</span>";
}

function priorityPill(priority) {
  return '<span class="priority-chip ' + priorityClass(priority) + '">' + icon("alert", "icon-sm") + escapeHtml(priorityLabel(priority)) + "</span>";
}

function visitCard(visit) {
  const client = clientFor(visit);
  const progress = requiredProgress(visit);
  const tech = technicianFor(visit);
  return '<article class="visit-card"><div class="visit-photo" style="background-position:' + inspectionPosition(client.imageIndex) + '">' +
    '<span class="photo-tag">' + icon("tool", "icon-sm") + escapeHtml(visit.category) + '</span>' +
    '<span class="photo-tag photo-tag-light">' + escapeHtml(visit.id) + "</span></div>" +
    '<div class="visit-card-body"><div class="visit-card-top"><div><h3>' + escapeHtml(visit.title) + '</h3><p class="visit-client">' + escapeHtml(client.name) + "</p></div>" + priorityPill(visit.priority) + "</div>" +
    '<div class="visit-meta"><div class="meta-line">' + icon("calendar") + "<span>" + dateLabel(visit.scheduledDate, { day: "2-digit", month: "short" }) + " · " + escapeHtml(visit.time) + "–" + escapeHtml(visit.dueTime) + "</span></div>" +
    '<div class="meta-line">' + icon("pin") + "<span>" + escapeHtml(client.address) + " · " + escapeHtml(client.city) + "</span></div>" +
    (state.role === "supervisor" ? '<div class="meta-line">' + icon("user") + "<span>" + escapeHtml(tech.name) + "</span></div>" : "") + "</div>" +
    '<div class="check-progress"><div class="progress-label"><span>Checklist</span><span>' + progress.done + " de " + progress.total + "</span></div><div class=\"progress-track\"><div class=\"progress-fill\" style=\"width:" + progress.pct + '%"></div></div></div>' +
    '<div class="visit-card-footer">' + statusPill(visit.status) + '<button class="btn btn-quiet btn-small" type="button" data-action="open-visit" data-id="' + escapeHtml(visit.id) + '">Abrir visita</button></div>' +
    "</div></article>";
}

function quickFilter(range, text, count) {
  return '<button type="button" class="filter-pill ' + (state.filters.range === range ? "active" : "") + '" data-action="range" data-range="' + range + '">' + text + (count !== undefined ? '<span class="filter-count">' + count + "</span>" : "") + "</button>";
}

function filterControls() {
  return '<div class="filters-bar"><label class="search-field">' + icon("search") + '<span class="sr-only">Buscar visita</span><input type="search" placeholder="Cliente, endereço ou atividade" data-filter="query" value="' + escapeHtml(state.filters.query) + '"></label>' +
    '<label class="sr-only" for="filter-status">Filtrar por status</label><select class="select-field" id="filter-status" data-filter="status"><option value="all"' + (state.filters.status === "all" ? " selected" : "") + '>Todos os status</option>' +
    '<option value="pendente"' + (state.filters.status === "pendente" ? " selected" : "") + '>Pendente</option><option value="em_andamento"' + (state.filters.status === "em_andamento" ? " selected" : "") + '>Em andamento</option><option value="concluida"' + (state.filters.status === "concluida" ? " selected" : "") + '>Concluída</option><option value="com_pendencia"' + (state.filters.status === "com_pendencia" ? " selected" : "") + '>Com pendência</option></select>' +
    '<label class="sr-only" for="filter-priority">Filtrar por prioridade</label><select class="select-field" id="filter-priority" data-filter="priority"><option value="all"' + (state.filters.priority === "all" ? " selected" : "") + '>Toda prioridade</option><option value="urgente"' + (state.filters.priority === "urgente" ? " selected" : "") + '>Urgente</option><option value="alta"' + (state.filters.priority === "alta" ? " selected" : "") + '>Alta</option><option value="normal"' + (state.filters.priority === "normal" ? " selected" : "") + '>Normal</option><option value="baixa"' + (state.filters.priority === "baixa" ? " selected" : "") + '>Baixa</option></select></div>';
}

function renderTechnicianDashboard() {
  state.filters.range = state.filters.range || "today";
  const all = myVisits();
  const today = todayKey();
  const todayVisits = all.filter(visit => visit.scheduledDate === today);
  const active = all.filter(visit => visit.status === "em_andamento").length;
  const done = all.filter(visit => visit.status === "concluida").length;
  const hero = todayVisits.find(visit => visit.status === "em_andamento") || todayVisits.find(visit => visit.status === "pendente") || all.find(visit => visit.status !== "concluida") || all[0];
  const heroClient = hero ? clientFor(hero) : clientFor({});
  const list = visibleVisits();
  const greeting = new Date().getHours() < 12 ? "Bom dia" : (new Date().getHours() < 18 ? "Boa tarde" : "Boa noite");
  const user = getUser();
  const heroMarkup = hero
    ? '<section class="hero-card" style="background-position:' + inspectionPosition(heroClient.imageIndex) + '"><div class="hero-content"><p class="eyebrow">' + greeting + ", " + escapeHtml(user.name.split(" ")[0]) + '</p><h2>' + escapeHtml(hero.title) + '</h2><p>' + escapeHtml(heroClient.name) + " · " + dateLabel(hero.scheduledDate, { weekday: "long", day: "2-digit", month: "long" }) + " às " + escapeHtml(hero.time) + '</p><div class="hero-bottom"><span class="hero-count">' + icon("calendar", "icon-sm") + todayVisits.length + (todayVisits.length === 1 ? " visita no roteiro" : " visitas no roteiro") + '</span><button type="button" class="btn" data-action="open-visit" data-id="' + escapeHtml(hero.id) + '">Retomar visita</button></div></div></section>'
    : '<section class="empty-state"><strong>Nenhuma visita atribuída</strong><span>Crie uma inspeção para preencher seu roteiro.</span></section>';
  const createButton = state.role === "technician" ? '<button class="btn btn-primary" type="button" data-action="new-visit">' + icon("plus") + " Nova inspeção</button>" : "";
  const cards = list.length ? list.map(visitCard).join("") : '<div class="empty-state"><strong>Nenhuma visita encontrada</strong><span>Ajuste os filtros ou escolha outro período.</span></div>';
  const content = '<div class="page-heading"><div><p class="eyebrow">' + dateLong(today) + '</p><h1>Seu campo, sem interrupção.</h1><p>Registre cada etapa. As alterações seguem para o banco e permanecem disponíveis durante a rotina de campo.</p></div><div class="heading-actions">' + createButton + '<button class="btn btn-quiet" type="button" data-action="export-csv">' + icon("export") + " Exportar CSV</button></div></div>" +
    heroMarkup +
    '<section class="metric-grid">' +
    metricCard("Visitas de hoje", String(todayVisits.length), "Atribuídas ao seu perfil", "calendar", false) +
    metricCard("Em andamento", String(active), "Registros abertos", "tool", false) +
    metricCard("Concluídas", String(done), "No conjunto local", "checkCircle", false) +
    metricCard("Alterações pendentes", String(pendingQueueCount()), "Aguardando sincronização", "cloud", true) +
    "</section><div class=\"section-head\"><div><h2>Seu roteiro</h2><p>Escolha uma visita para continuar o registro.</p></div>" +
    '<button class="text-button" type="button" data-view="queue">Ver fila local ' + icon("cloud", "icon-sm") + "</button></div>" +
    '<div class="quick-filters">' + quickFilter("today", "Hoje", todayVisits.length) + quickFilter("upcoming", "Próximas") + quickFilter("all", "Todas", all.length) + "</div>" +
    filterControls() + '<section class="visit-grid" aria-label="Visitas atribuídas">' + cards + "</section>";
  renderShell(content);
}

function reviewVisits() {
  return state.visits.filter(visit => (visit.status === "concluida" || visit.status === "com_pendencia") && visit.reviewStatus === "aguardando")
    .sort((a, b) => (a.scheduledDate + a.time).localeCompare(b.scheduledDate + b.time));
}

function renderReviewCard(visit) {
  const client = clientFor(visit);
  const tech = technicianFor(visit);
  const photo = (visit.evidence || []).find(item => item.kind === "sprite");
  const image = photo
    ? 'background-image:url("/assets/evidence-contact-sheet.webp");background-position:' + evidencePosition(photo.index) + ";"
    : 'background-image:url("/assets/inspection-contact-sheet.webp");background-size:200% 400%;background-position:' + inspectionTilePosition(client.imageIndex) + ";";
  return '<article class="surface-card review-card"><div class="review-photo" style="' + image + '"></div><div class="review-body">' +
    '<span class="review-chip">' + icon("clock", "icon-sm") + "Aguardando revisão</span><h3>" + escapeHtml(visit.title) + '</h3><p>' + escapeHtml(client.name) + " · " + escapeHtml(tech.name) + '</p>' +
    '<button class="btn btn-quiet btn-small" type="button" data-action="open-visit" data-id="' + escapeHtml(visit.id) + '">Revisar registro</button></div></article>';
}

function renderSupervisorDashboard() {
  const all = state.visits;
  const total = all.length || 1;
  const done = all.filter(visit => visit.status === "concluida").length;
  const issue = all.filter(visit => visit.status === "com_pendencia").length;
  const inProgress = all.filter(visit => visit.status === "em_andamento").length;
  const pending = all.filter(visit => visit.status === "pendente").length;
  const reviews = reviewVisits();
  const urgent = all.filter(visit => visit.priority === "urgente" && visit.status !== "concluida").length;
  const donePct = (done / total * 100).toFixed(1) + "%";
  const issuePct = ((done + issue) / total * 100).toFixed(1) + "%";
  const progressPct = ((done + issue + inProgress) / total * 100).toFixed(1) + "%";
  const team = state.technicians.map(tech => {
    const items = all.filter(visit => visit.technicianId === tech.id);
    const complete = items.filter(visit => visit.status === "concluida").length;
    const pct = items.length ? Math.round(complete / items.length * 100) : 0;
    return '<div class="team-row"><span class="avatar">' + escapeHtml(tech.initials) + '</span><div><strong>' + escapeHtml(tech.name) + '</strong><small>' + escapeHtml(tech.region) + '</small><div class="workload-track"><span style="width:' + pct + '%"></span></div></div><span class="team-count">' + items.length + " visita" + (items.length === 1 ? "" : "s") + "<br>" + pct + "% concluído</span></div>";
  }).join("");
  const reviewMarkup = reviews.length ? '<div class="review-grid">' + reviews.map(renderReviewCard).join("") + "</div>" :
    '<div class="empty-state"><strong>Sem registros para revisar</strong><span>Novas conclusões aparecem aqui para conferência.</span></div>';
  const ring = '<div class="status-overview"><div class="status-ring" style="--ring-done:' + donePct + ';--ring-issue:' + issuePct + ';--ring-progress:' + progressPct + '"><div class="ring-center"><strong>' + all.length + '</strong><small>visitas</small></div></div><div class="legend-stack">' +
    '<div class="legend-row"><span class="legend-name"><i class="legend-dot done"></i>Concluídas</span><strong>' + done + '</strong></div>' +
    '<div class="legend-row"><span class="legend-name"><i class="legend-dot issue"></i>Com pendência</span><strong>' + issue + '</strong></div>' +
    '<div class="legend-row"><span class="legend-name"><i class="legend-dot mid"></i>Em andamento</span><strong>' + inProgress + '</strong></div>' +
    '<div class="legend-row"><span class="legend-name"><i class="legend-dot"></i>Pendentes</span><strong>' + pending + "</strong></div></div></div>";
  const content = '<div class="page-heading"><div><p class="eyebrow">Supervisão de campo</p><h1>Operação em perspectiva.</h1><p>Acompanhe o que avançou e dê retorno aos registros que precisam de atenção.</p></div><div class="heading-actions"><button class="btn btn-quiet" type="button" data-action="export-csv">' + icon("export") + " Exportar registros</button></div></div>" +
    '<section class="metric-grid">' +
    metricCard("Visitas acompanhadas", String(all.length), "Em toda a operação", "clipboard", false) +
    metricCard("Aguardando revisão", String(reviews.length), "Registros enviados", "review", true) +
    metricCard("Com pendência", String(issue), "Precisam de acompanhamento", "alert", false) +
    metricCard("Prioridade urgente", String(urgent), "Atenção operacional", "clock", false) +
    '</section><div class="dashboard-columns"><div><div class="section-head"><div><h2>Revisão de registros</h2><p>Confira evidências, checklist e observações.</p></div><button class="text-button" type="button" data-view="supervisor">Abrir fila ' + icon("review", "icon-sm") + "</button></div>" + reviewMarkup +
    '<div class="section-head"><div><h2>Distribuição da equipe</h2><p>Volume e conclusão por profissional.</p></div></div><section class="surface-card insight-card"><div class="team-stack">' + team + "</div></section></div>" +
    '<div class="detail-aside"><section class="surface-card insight-card"><h3>Ritmo da operação</h3><p>Estados atuais das visitas no conjunto local.</p>' + ring + '</section>' +
    '<section class="surface-card insight-card"><h3>Próximas prioridades</h3><p>Itens que merecem atenção na rotina da equipe.</p><div class="legend-stack">' +
    '<div class="legend-row"><span class="legend-name">' + icon("clock", "icon-sm") + 'Urgentes em aberto</span><strong>' + urgent + '</strong></div>' +
    '<div class="legend-row"><span class="legend-name">' + icon("review", "icon-sm") + 'Aguardando revisão</span><strong>' + reviews.length + '</strong></div>' +
    '<div class="legend-row"><span class="legend-name">' + icon("alert", "icon-sm") + 'Com pendência</span><strong>' + issue + '</strong></div></div></section></div></div>';
  renderShell(content);
}

function renderVisitsView() {
  const all = state.role === "supervisor" ? state.visits : state.visits.filter(visit => visit.technicianId === state.userId);
  const filtered = visibleVisits({ range: "all" });
  const cards = filtered.length ? filtered.map(visitCard).join("") : '<div class="empty-state"><strong>Nenhuma visita encontrada</strong><span>Experimente mudar os filtros.</span></div>';
  const createButton = state.role === "technician" ? '<button class="btn btn-primary" type="button" data-action="new-visit">' + icon("plus") + " Nova inspeção</button>" : "";
  const content = '<div class="page-heading"><div><p class="eyebrow">' + (state.role === "supervisor" ? "Acompanhamento" : "Seu roteiro completo") + '</p><h1>Visitas atribuídas.</h1><p>' + (state.role === "supervisor" ? "Explore registros de toda a equipe, sem depender de uma visualização tabular." : "Filtre por data, andamento ou prioridade para chegar mais rápido ao que importa.") + "</p></div><div class=\"heading-actions\">" + createButton + '<button class="btn btn-quiet" type="button" data-action="export-csv">' + icon("export") + " CSV local</button></div></div>" +
    '<div class="quick-filters">' + quickFilter("all", "Todas", all.length) + quickFilter("today", "Hoje", all.filter(visit => visit.scheduledDate === todayKey()).length) + quickFilter("upcoming", "A partir de hoje") + "</div>" +
    filterControls() + '<section class="visit-grid" aria-label="Visitas">' + cards + "</section>";
  renderShell(content);
}

function renderSupervisorReviews() {
  const reviews = reviewVisits();
  const content = '<div class="page-heading"><div><p class="eyebrow">Conferência do trabalho</p><h1>Registros para revisar.</h1><p>Veja as evidências e o checklist antes de aprovar ou solicitar um ajuste.</p></div><div class="heading-actions"><button class="btn btn-quiet" type="button" data-action="export-csv">' + icon("export") + " Exportar CSV</button></div></div>" +
    '<section class="metric-grid">' +
    metricCard("Na fila de revisão", String(reviews.length), "Conclusões e pendências", "review", true) +
    metricCard("Aprovadas", String(state.visits.filter(visit => visit.reviewStatus === "aprovado").length), "Conferidas pela supervisão", "checkCircle", false) +
    metricCard("Ajustes solicitados", String(state.visits.filter(visit => visit.reviewStatus === "ajuste_solicitado").length), "Retorno local ao técnico", "alert", false) +
    metricCard("Operações locais", String(pendingQueueCount()), "Aguardando processamento", "cloud", false) +
    '</section><section class="review-grid">' + (reviews.length ? reviews.map(renderReviewCard).join("") : '<div class="empty-state"><strong>Fila vazia por enquanto</strong><span>Quando uma visita for concluída ou registrada com pendência, ela pode entrar aqui para revisão.</span></div>') + "</section>";
  renderShell(content);
}

function answerLabel(value) {
  return ({ conforme: "Conforme", ajuste: "Ajuste necessário", nao_se_aplica: "Não se aplica" })[value] || "Sem resposta";
}

function renderChecklistItem(item, editable) {
  const answers = editable
    ? '<div class="answer-group" role="group" aria-label="Resposta para ' + escapeHtml(item.label) + '">' +
      '<button type="button" class="answer-btn" data-action="check-answer" data-item="' + escapeHtml(item.id) + '" data-answer="conforme" aria-pressed="' + (item.answer === "conforme") + '">' + icon("check", "icon-sm") + "Conforme</button>" +
      '<button type="button" class="answer-btn" data-action="check-answer" data-item="' + escapeHtml(item.id) + '" data-answer="ajuste" aria-pressed="' + (item.answer === "ajuste") + '">' + icon("alert", "icon-sm") + "Ajuste</button>" +
      '<button type="button" class="answer-btn" data-action="check-answer" data-item="' + escapeHtml(item.id) + '" data-answer="nao_se_aplica" aria-pressed="' + (item.answer === "nao_se_aplica") + '">Não se aplica</button></div>' +
      '<label class="sr-only" for="note-' + escapeHtml(item.id) + '">Observação do item ' + escapeHtml(item.label) + "</label>" +
      '<textarea class="check-note" id="note-' + escapeHtml(item.id) + '" data-check-note="' + escapeHtml(item.id) + '" rows="1" placeholder="Detalhe opcional deste item">' + escapeHtml(item.note || "") + "</textarea>"
    : '<div class="answer-group"><span class="status-chip ' + (item.answer === "ajuste" ? "issue" : (item.answer ? "done" : "pending")) + '">' +
      icon(item.answer === "ajuste" ? "alert" : (item.answer ? "checkCircle" : "clock"), "icon-sm") + escapeHtml(answerLabel(item.answer)) + "</span></div>" +
      (item.note ? '<p class="small muted">' + escapeHtml(item.note) + "</p>" : "");
  return '<div class="check-item ' + (item.answer === "ajuste" ? "needs-attention" : "") + '"><div class="check-item-head"><strong>' + escapeHtml(item.label) + '</strong><small>' + (item.required === false ? "Opcional" : "Obrigatório") + "</small></div>" + answers + "</div>";
}

function renderEvidence(visit, editable) {
  const photos = visit.evidence || [];
  const tiles = photos.map((photo, index) => {
    const content = photo.kind === "data"
      ? '<img src="' + escapeHtml(photo.dataUrl) + '" alt="Evidência ' + (index + 1) + ' da visita">'
      : photo.kind === "r2"
        ? '<img data-evidence-id="' + escapeHtml(photo.id) + '" alt="Evidência ' + (index + 1) + ' da visita" loading="lazy">'
        : '<span class="evidence-label">' + escapeHtml(photo.name || "Evidência de campo") + "</span>";
    const style = photo.kind === "data"
      ? ' style="background-image:none"'
      : ' style="background-position:' + evidencePosition(photo.index) + '"';
    return '<div class="evidence-tile"' + style + '>' + content +
      (editable ? '<button type="button" class="remove-evidence" data-action="remove-evidence" data-index="' + index + '" aria-label="Remover evidência">' + icon("x", "icon-sm") + "</button>" : "") + "</div>";
  }).join("");
  return tiles || '<div class="empty-state" style="grid-column:1/-1;padding:22px 12px"><strong>Nenhuma imagem anexada</strong><span>As evidências aparecem aqui.</span></div>';
}

function validationMarkup() {
  return '<div class="validation-box" id="visit-validation" role="alert"></div>';
}

function renderVisitDetail() {
  const visit = state.visits.find(item => item.id === state.currentVisitId);
  if (!visit) {
    renderShell('<div class="empty-state"><strong>Esta visita não está disponível</strong><button class="btn btn-quiet" data-view="visits">Voltar às visitas</button></div>');
    return;
  }
  const client = clientFor(visit);
  const tech = technicianFor(visit);
  const editable = state.role === "technician" && visit.status !== "concluida";
  const progress = requiredProgress(visit);
  const checklist = '<section class="surface-card form-card"><h2>Checklist da visita</h2><p>' + progress.done + " de " + progress.total + " verificações registradas. Campos obrigatórios precisam de resposta antes da conclusão.</p><div class=\"checklist-list\">" +
    (visit.checklist || []).map(item => renderChecklistItem(item, editable)).join("") + "</div></section>";
  const observation = editable
    ? '<section class="surface-card form-card"><h2>Observações do local</h2><p>Registre contexto, ocorrências ou orientações recebidas.</p><label class="field-label" for="visit-observation">Anotação</label><textarea class="text-area" id="visit-observation" data-field="observation" data-id="' + escapeHtml(visit.id) + '" maxlength="1600" placeholder="O que precisa permanecer registrado?">' + escapeHtml(visit.observation || "") + "</textarea><div class=\"helper-text\"><span>Rascunhos ficam disponíveis neste aparelho até a sincronização.</span><span id=\"observation-count\">" + String((visit.observation || "").length) + " / 1.600</span></div>" + validationMarkup() + '<div class="autosave-line" id="autosave-line">' + icon("checkCircle", "icon-sm") + "As alterações são salvas automaticamente." + "</div></section>"
    : '<section class="surface-card form-card"><h2>Observações do local</h2><p>' + escapeHtml(visit.observation || "Nenhuma observação registrada.") + "</p>" + (visit.reviewNote ? '<div class="notice-card">' + icon("alert") + "<p><strong>Retorno da supervisão</strong><br>" + escapeHtml(visit.reviewNote) + "</p></div>" : "") + "</section>";
  const evidence = '<section class="surface-card form-card"><h2>Evidências de imagem</h2><p>' + (editable ? "As imagens são protegidas e vinculadas a esta visita." : "Fotografias registradas durante a visita.") + '</p><div class="evidence-grid">' + renderEvidence(visit, editable) + "</div>" +
    (editable && (visit.evidence || []).length < 6 ? '<label class="upload-box" for="evidence-input">' + icon("camera", "icon-lg") + '<span><strong>Adicionar foto</strong><small>Escolha uma imagem ou use a câmera do celular · até 6 arquivos</small></span><input id="evidence-input" type="file" accept="image/*" capture="environment" multiple></label>' : "") + "</section>";
  const clientImage = inspectionPosition(client.imageIndex);
  const facts = '<div class="detail-facts"><div class="fact-box"><small>Data e horário</small><strong>' + dateLabel(visit.scheduledDate, { day: "2-digit", month: "short" }) + " · " + escapeHtml(visit.time) + '</strong></div><div class="fact-box"><small>Prazo</small><strong>' + escapeHtml(visit.dueTime) + '</strong></div><div class="fact-box"><small>Responsável</small><strong>' + escapeHtml(tech.name.split(" ")[0]) + "</strong></div></div>";
  const reviewActions = state.role === "supervisor"
    ? '<div class="review-actions"><strong>Decisão da revisão</strong><label class="field-label" for="review-note">Comentário para o técnico</label><textarea class="text-area" id="review-note" maxlength="700" placeholder="Adicione uma orientação se necessário.">' + escapeHtml(visit.reviewNote || "") + "</textarea>" +
      (visit.reviewStatus === "aguardando"
        ? '<button class="btn btn-primary btn-full" type="button" data-action="review-approve" data-id="' + escapeHtml(visit.id) + '">' + icon("checkCircle") + " Aprovar registro</button><button class=\"btn btn-ruby-soft btn-full\" type=\"button\" data-action=\"review-adjust\" data-id=\"" + escapeHtml(visit.id) + '">' + icon("alert") + " Solicitar ajuste</button>"
        : '<span class="status-chip ' + (visit.reviewStatus === "aprovado" ? "done" : "issue") + '">' + icon(visit.reviewStatus === "aprovado" ? "checkCircle" : "alert", "icon-sm") + escapeHtml(reviewLabel(visit.reviewStatus)) + "</span>") + "</div>"
    : "";
  const actions = editable
    ? '<div class="detail-actions"><button class="btn btn-quiet btn-full" type="button" data-action="save-progress" data-id="' + escapeHtml(visit.id) + '">' + icon("file") + " Salvar progresso</button><button class=\"btn btn-primary btn-full\" type=\"button\" data-action=\"complete-visit\" data-id=\"" + escapeHtml(visit.id) + '">' + icon("checkCircle") + " Concluir visita</button><button class=\"btn btn-ruby-soft btn-full\" type=\"button\" data-action=\"mark-issue\" data-id=\"" + escapeHtml(visit.id) + '">' + icon("alert") + " Registrar pendência</button></div>"
    : reviewActions;
  const instruction = '<div class="instruction-box">' + icon("file") + "<div><strong>Instruções da visita</strong><p>" + escapeHtml(visit.instructions || "Sem instruções adicionais.") + "</p></div></div>";
  const content = '<div class="page-heading"><div><button class="text-button" type="button" data-action="back-to-visits">' + icon("back", "icon-sm") + " Voltar às visitas</button><p class=\"eyebrow\">" + escapeHtml(visit.id) + " · " + escapeHtml(visit.category) + '</p><h1>' + escapeHtml(statusLabel(visit.status)) + '</h1></div><div class="heading-actions">' + priorityPill(visit.priority) + "</div></div>" +
    '<div class="detail-layout"><div class="detail-main"><section class="detail-hero"><div class="detail-photo" style="background-position:' + clientImage + '"><h1>' + escapeHtml(visit.title) + "</h1></div>" +
    '<div class="detail-info"><div class="detail-client-row"><div><h2>' + escapeHtml(client.name) + '</h2><p>' + icon("pin", "icon-sm") + " " + escapeHtml(client.address) + " · " + escapeHtml(client.district) + ", " + escapeHtml(client.city) + "–" + escapeHtml(client.state) + "</p></div>" + statusPill(visit.status) + "</div>" + facts + instruction + "</div></section>" +
    checklist + observation + evidence + "</div><aside class=\"detail-aside\"><section class=\"surface-card form-card\"><h2>Resumo da visita</h2><p>Acompanhe os pontos essenciais deste atendimento.</p><div class=\"legend-stack\"><div class=\"legend-row\"><span class=\"legend-name\">Prioridade</span>" + priorityPill(visit.priority) + "</div><div class=\"legend-row\"><span class=\"legend-name\">Revisão</span><span class=\"review-chip\">" + escapeHtml(reviewLabel(visit.reviewStatus)) + "</span></div><div class=\"legend-row\"><span class=\"legend-name\">Checklist preenchido</span><strong>" + progress.done + " / " + progress.total + "</strong></div><div class=\"legend-row\"><span class=\"legend-name\">Fotos anexadas</span><strong>" + (visit.evidence || []).length + "</strong></div></div>" + actions + "</section>" +
    '<section class="surface-card insight-card"><h3>Próxima etapa</h3><p>' + (state.role === "supervisor"
      ? (visit.reviewStatus === "aguardando" ? "Confira as respostas e evidências; depois registre sua decisão para a equipe." : "O parecer está registrado. Consulte o histórico do checklist e das observações para acompanhar o caso.")
      : (progress.done < progress.total ? "Responda às verificações obrigatórias, registre as observações necessárias e anexe as fotos do atendimento." : "Checklist completo. Revise as evidências antes de concluir a visita ou registrar uma pendência.")) + '</p></section></aside></div>';
  renderShell(content);
}

function renderNewVisit() {
  const clientOptions = state.clients.map(client => '<option value="' + escapeHtml(client.id) + '">' + escapeHtml(client.name) + " · " + escapeHtml(client.city) + "</option>").join("");
  const today = todayKey();
  const content = '<div class="page-heading"><div><button class="text-button" type="button" data-action="back-to-visits">' + icon("back", "icon-sm") + " Voltar às visitas</button><p class=\"eyebrow\">Novo registro</p><h1>Nova inspeção.</h1><p>O roteiro é sincronizado com a operação quando houver conexão.</p></div></div>" +
    '<div class="detail-layout"><section class="surface-card form-card"><form id="new-visit-form"><div class="section-head" style="margin-top:0"><div><h2>Dados da visita</h2><p>Os campos com asterisco são obrigatórios.</p></div><span class="status-chip pending">Novo registro</span></div>' +
    '<label class="field-label" for="new-title">Atividade *</label><input class="text-area" style="min-height:46px;resize:none" id="new-title" name="title" minlength="5" maxlength="100" placeholder="Ex.: Verificação do quadro elétrico" required>' +
    '<div class="detail-facts"><div><label class="field-label" for="new-client">Cliente *</label><select class="select-field" style="width:100%;max-width:none" id="new-client" name="clientId" required><option value="">Selecione</option>' + clientOptions + "</select></div>" +
    '<div><label class="field-label" for="new-category">Categoria *</label><select class="select-field" style="width:100%;max-width:none" id="new-category" name="category" required><option>Climatização</option><option>Elétrica</option><option>Hidráulica</option><option>Segurança</option><option>Energia solar</option><option>Elevadores</option><option>Instalações</option></select></div>' +
    '<div><label class="field-label" for="new-priority">Prioridade</label><select class="select-field" style="width:100%;max-width:none" id="new-priority" name="priority"><option value="normal">Normal</option><option value="alta">Alta</option><option value="urgente">Urgente</option><option value="baixa">Baixa</option></select></div>' +
    '<div><label class="field-label" for="new-date">Data *</label><input class="select-field" style="width:100%;max-width:none" id="new-date" name="scheduledDate" type="date" value="' + today + '" required></div>' +
    '<div><label class="field-label" for="new-time">Início *</label><input class="select-field" style="width:100%;max-width:none" id="new-time" name="time" type="time" value="09:00" required></div>' +
    '<div><label class="field-label" for="new-due">Prazo *</label><input class="select-field" style="width:100%;max-width:none" id="new-due" name="dueTime" type="time" value="11:00" required></div></div>' +
    '<label class="field-label" for="new-instructions" style="margin-top:17px">Instruções *</label><textarea class="text-area" id="new-instructions" name="instructions" minlength="10" maxlength="700" placeholder="Descreva o local, o acesso e os pontos de atenção." required></textarea>' +
    '<div class="validation-box" id="new-validation" role="alert"></div><div class="detail-actions" style="position:static;box-shadow:none;padding:0;margin:18px 0 0"><button class="btn btn-primary btn-full" type="submit">' + icon("plus") + " Criar visita</button><button class=\"btn btn-quiet btn-full\" type=\"button\" data-action=\"back-to-visits\">Cancelar</button></div></form></section>" +
    '<aside class="detail-aside"><section class="surface-card form-card"><h2>Checklist inicial</h2><p>Quatro verificações serão adicionadas à atividade e poderão ser respondidas durante o atendimento.</p><div class="checklist-list">' +
    '<div class="check-item"><div class="check-item-head"><strong>Inspeção visual do equipamento</strong><small>Obrigatório</small></div></div><div class="check-item"><div class="check-item-head"><strong>Segurança e organização do acesso</strong><small>Obrigatório</small></div></div><div class="check-item"><div class="check-item-head"><strong>Funcionamento e sinais de desgaste</strong><small>Obrigatório</small></div></div><div class="check-item"><div class="check-item-head"><strong>Registro de evidência e conclusão</strong><small>Obrigatório</small></div></div></div></section>' +
    '<section class="surface-card insight-card"><h3>Depois de criar</h3><p>A visita passa a compor o roteiro do responsável. No atendimento, a equipe pode preencher o checklist, registrar observações e anexar evidências.</p></section></aside></div>';
  renderShell(content);
}

function queueItemMarkup(item, archived) {
  const visit = state.visits.find(record => record.id === item.visitId);
  const client = visit ? clientFor(visit) : { name: "Registro removido" };
  const updated = item.updatedAt ? new Date(item.updatedAt).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" }) : "horário não informado";
  const count = Number(item.changes || 1);
  const status = archived
    ? '<span class="status-chip done">' + icon("checkCircle", "icon-sm") + 'No Cloudflare</span>'
    : '<span class="review-chip">' + icon("clock", "icon-sm") + 'Pendente</span>';
  return '<article class="queue-item ' + (archived ? "synced" : "") + '"><span class="queue-icon">' +
    icon(archived ? "checkCircle" : "cloud") + '</span><div><strong>' + escapeHtml(visit ? visit.title : item.label || "Visita") +
    '</strong><small>' + escapeHtml(client.name) + " · " + count + (count === 1 ? " alteração" : " alterações") +
    " · Atualizado " + updated + '</small></div>' + status + '</article>';
}

function queueVisitMarkup(visit) {
  const client = clientFor(visit);
  const progress = requiredProgress(visit);
  return '<article class="queue-item"><span class="queue-icon">' + icon(statusIcon(visit.status)) + '</span><div><strong>' + escapeHtml(visit.title) +
    '</strong><small>' + escapeHtml(client.name) + " · " + dateLabel(visit.scheduledDate, { day: "2-digit", month: "short" }) +
    " · " + escapeHtml(visit.time) + '</small><small>Checklist ' + progress.done + "/" + progress.total + " · " + escapeHtml(priorityLabel(visit.priority)) +
    '</small></div><button class="btn btn-quiet btn-small" type="button" data-action="open-visit" data-id="' + escapeHtml(visit.id) + '">Abrir</button></article>';
}

function renderQueue() {
  const queueVisits = state.role === "supervisor" ? state.visits.slice() : myVisits();
  const visibleVisitIds = new Set(queueVisits.map(visit => visit.id));
  const userQueue = state.queue.filter(item => visibleVisitIds.has(item.visitId));
  const pending = userQueue.filter(item => item.state === "aguardando");
  const archived = userQueue.filter(item => item.state === "sincronizado").sort((a, b) => (b.updatedAt || b.createdAt || "").localeCompare(a.updatedAt || a.createdAt || ""));
  const records = [...pending, ...archived].sort((a, b) => (b.updatedAt || b.createdAt || "").localeCompare(a.updatedAt || a.createdAt || ""));
  const visits = queueVisits.slice().sort((a, b) => (b.scheduledDate + b.time).localeCompare(a.scheduledDate + a.time)).slice(0, 4);
  const done = queueVisits.filter(visit => visit.status === "concluida").length;
  const reviews = queueVisits.filter(visit => (visit.status === "concluida" || visit.status === "com_pendencia") && visit.reviewStatus === "aguardando").length;
  const content = '<div class="page-heading"><div><p class="eyebrow">Atividade da conta</p><h1>Sincronização e continuidade.</h1><p>Acompanhe o envio dos registros e as visitas que seguem em andamento.</p></div><div class="heading-actions">' + (pending.length && !isOffline() ? '<button class="btn btn-primary" type="button" data-action="sync-now">' + icon("sync") + " Enviar alterações</button>" : "") + '<button class="btn btn-quiet" type="button" data-view="visits">' + icon("clipboard") + " Ver visitas</button></div></div>" +
    '<section class="queue-banner"><div><p class="eyebrow" style="color:#CBD3D5">' + (isOffline() ? "TRABALHO OFFLINE" : "CLOUDFLARE D1") + '</p><h2>' + (isOffline() ? "O roteiro continua disponível." : "Os registros ficam ligados ao banco da operação.") + '</h2><p>' + (isOffline() ? "As alterações ficam na fila até que a conexão retorne." : "Cada edição é enviada com sua conta e as permissões do seu perfil.") + '</p></div><div class="queue-number"><strong>' + pending.length + '</strong><span>pendentes</span></div></section>' +
    '<section class="metric-grid">' +
    metricCard("Operações pendentes", String(pending.length), "Aguardando processamento", "cloud", pending.length > 0) +
    metricCard("Visitas acompanhadas", String(queueVisits.length), state.role === "supervisor" ? "Em toda a equipe" : "No seu roteiro", "clipboard", false) +
    metricCard("Aguardando revisão", String(reviews), "Para conferência da supervisão", "review", false) +
    metricCard("Concluídas", String(done), "Atendimentos registrados", "checkCircle", false) +
    '</section><div class="queue-lanes"><section class="surface-card queue-lane"><div class="lane-head"><h2>Histórico de alterações</h2><span class="lane-count">' + records.length + "</span></div><div class=\"queue-list\">" + (records.length ? records.map(item => queueItemMarkup(item, item.state !== "aguardando")).join("") : '<div class="empty-state" style="padding:26px 12px"><strong>Nenhuma alteração pendente</strong><span>As mudanças salvas aparecerão nesta atividade.</span></div>') + "</div></section>" +
    '<section class="surface-card queue-lane"><div class="lane-head"><h2>Visitas em acompanhamento</h2><span class="lane-count">' + queueVisits.length + "</span></div><div class=\"queue-list\">" + (visits.length ? visits.map(queueVisitMarkup).join("") : '<div class="empty-state" style="padding:26px 12px"><strong>Nenhuma visita cadastrada</strong><span>As atividades do seu roteiro vão aparecer aqui.</span></div>') + "</div></section></div>" +
    '<div class="queue-footnote"><strong>Proteção contra duplicidade:</strong> cada visita mantém uma operação estável na fila. Edições repetidas atualizam o mesmo registro em vez de criar cópias.</div>';
  renderShell(content);
}

function renderUsersView() {
  const user = getUser();
  if (!user.isAdmin) {
    renderShell('<div class="empty-state"><strong>Acesso restrito</strong><span>Somente o administrador principal pode gerenciar contas da equipe.</span></div>');
    return;
  }
  const users = state.managedUsers.map(account => {
    const professional = account.technicianId ? state.technicians.find(person => person.id === account.technicianId) : null;
    return '<article class="team-account"><span class="avatar">' + escapeHtml((account.name || "U").split(/\s+/).slice(0, 2).map(part => part[0]).join("").toUpperCase()) + '</span><div><strong>' + escapeHtml(account.name) + '</strong><small>' + escapeHtml(account.email) + '</small><small>' + (account.role === "technician" ? "Técnico · " + escapeHtml(professional ? professional.region : "Equipe de campo") : "Supervisão") + (account.isAdmin ? " · Administrador" : "") + '</small></div><span class="status-chip ' + (account.active ? "done" : "pending") + '">' + (account.active ? "Ativo" : "Inativo") + '</span>' + (!account.isAdmin ? '<button class="btn btn-quiet btn-small" type="button" data-action="toggle-user" data-id="' + escapeHtml(account.id) + '" data-active="' + String(!account.active) + '">' + (account.active ? "Desativar" : "Ativar") + "</button>" : "") + "</article>";
  }).join("");
  const techOptions = state.technicians.map(person => '<option value="' + escapeHtml(person.id) + '">' + escapeHtml(person.name) + " · " + escapeHtml(person.region) + "</option>").join("");
  const content = '<div class="page-heading"><div><p class="eyebrow">Administração da operação</p><h1>Acessos da equipe.</h1><p>Crie contas individuais e mantenha cada acesso vinculado à função correta.</p></div><div class="heading-actions"><button class="btn btn-quiet" type="button" data-action="reload-users">' + icon("sync") + " Atualizar</button></div></div>" +
    '<div class="user-admin-grid"><section class="surface-card form-card"><div class="section-head"><div><h2>Novo acesso</h2><p>A senha inicial deve ter no mínimo 12 caracteres.</p></div></div><form id="create-user-form"><label class="field-label" for="account-name">Nome completo</label><input class="text-area" id="account-name" name="name" minlength="2" maxlength="120" autocomplete="name" required><label class="field-label" for="account-email">E-mail de acesso</label><input class="text-area" id="account-email" name="email" type="email" maxlength="254" autocomplete="email" required><label class="field-label" for="account-role">Perfil</label><select class="select-field" id="account-role" name="role" required><option value="technician">Técnico de campo</option><option value="supervisor">Supervisão</option></select><label class="field-label" for="account-tech">Profissional vinculado</label><select class="select-field" id="account-tech" name="technicianId"><option value="">Selecione um profissional</option>' + techOptions + '</select><label class="field-label" for="account-password">Senha inicial</label><input class="text-area" id="account-password" name="password" type="password" minlength="12" maxlength="128" autocomplete="new-password" required><p class="helper-text">Entregue as credenciais ao colaborador por um canal privado.</p><div class="login-error" id="account-error" role="alert"></div><button class="btn btn-primary btn-full" type="submit">Criar acesso</button></form></section>' +
    '<section class="surface-card form-card"><div class="section-head"><div><h2>Contas cadastradas</h2><p>' + state.managedUsers.length + ' acesso' + (state.managedUsers.length === 1 ? "" : "s") + ' no sistema.</p></div></div><div class="team-account-list">' + (users || '<div class="empty-state"><strong>Nenhum usuário cadastrado</strong></div>') + '</div></section></div>';
  renderShell(content);
}

function render() {
  if (!IS_LOGIN_ENTRY) {
    renderLanding();
    return;
  }
  if (!state.userId || !state.role) {
    renderLogin();
    return;
  }
  if (state.view === "detail") return renderVisitDetail();
  if (state.view === "new") return renderNewVisit();
  if (state.view === "queue") return renderQueue();
  if (state.view === "supervisor") return renderSupervisorReviews();
  if (state.view === "users") return renderUsersView();
  if (state.view === "users") return renderUsersView();
  if (state.view === "visits") return renderVisitsView();
  if (state.role === "supervisor") return renderSupervisorDashboard();
  return renderTechnicianDashboard();
}

let databasePromise = null;

function openDatabase() {
  if (databasePromise) return databasePromise;
  databasePromise = new Promise((resolve, reject) => {
    if (!("indexedDB" in window)) {
      reject(new Error("Este navegador não disponibiliza armazenamento local."));
      return;
    }
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      STORE_NAMES.forEach(name => {
        if (!db.objectStoreNames.contains(name)) {
          const keyPath = name === "meta" ? "key" : (name === "queue" ? "operationKey" : "id");
          db.createObjectStore(name, { keyPath });
        }
      });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error("Não foi possível abrir o armazenamento local."));
  });
  return databasePromise;
}

async function dbGet(storeName, key) {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const request = db.transaction(storeName, "readonly").objectStore(storeName).get(key);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function dbGetAll(storeName) {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const request = db.transaction(storeName, "readonly").objectStore(storeName).getAll();
    request.onsuccess = () => resolve(request.result || []);
    request.onerror = () => reject(request.error);
  });
}

async function dbPut(storeName, value) {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, "readwrite");
    tx.objectStore(storeName).put(value);
    tx.oncomplete = () => resolve(value);
    tx.onerror = () => reject(tx.error || new Error("Falha ao salvar no aparelho."));
    tx.onabort = () => reject(tx.error || new Error("A gravação local foi interrompida."));
  });
}

async function dbPutMany(storeName, values) {
  if (!values || !values.length) return;
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, "readwrite");
    const store = tx.objectStore(storeName);
    values.forEach(value => store.put(value));
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error("Falha ao preparar os dados iniciais."));
    tx.onabort = () => reject(tx.error || new Error("A gravação inicial foi interrompida."));
  });
}

async function dbSetMeta(key, value) {
  return dbPut("meta", { key, value });
}

async function dbMeta(key, fallback) {
  const record = await dbGet("meta", key);
  return record ? record.value : fallback;
}

function normalizeBootstrap(data) {
  return !!(data && Array.isArray(data.clients) && Array.isArray(data.technicians) && Array.isArray(data.supervisors) && Array.isArray(data.visits));
}

async function apiRequest(path, options = {}) {
  const base = state.apiBase || API_BASE;
  if (!base) throw new Error("A conexão com o serviço não está configurada.");
  const headers = new Headers(options.headers || {});
  headers.set("Accept", "application/json");
  if (options.body != null && typeof options.body !== "string") {
    headers.set("Content-Type", "application/json");
    options.body = JSON.stringify(options.body);
  }
  if (state.token && options.auth !== false) headers.set("Authorization", "Bearer " + state.token);
  const requestOptions = { method: options.method || "GET", headers, cache: "no-store", body: options.body };
  if (requestOptions.method === "GET" || requestOptions.method === "HEAD") delete requestOptions.body;
  const response = await fetch(base + path, requestOptions);
  let data = {};
  if (response.headers.get("content-type")?.includes("application/json")) {
    try { data = await response.json(); } catch { data = {}; }
  }
  if (!response.ok) {
    const error = new Error(data.error || "Não foi possível concluir a solicitação.");
    error.status = response.status;
    throw error;
  }
  state.apiStatus = "online";
  return data;
}

async function fetchBootstrap() {
  if (!state.token || isOffline()) {
    state.apiStatus = isOffline() ? "offline" : "unavailable";
    return null;
  }
  try {
    const data = await apiRequest("/api/bootstrap");
    if (!normalizeBootstrap(data)) throw new Error("A estrutura do conjunto inicial está incompleta.");
    return data;
  } catch (error) {
    state.apiStatus = error.status === 401 ? "expired" : "unavailable";
    throw error;
  }
}

async function dbClear(storeName) {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, "readwrite");
    tx.objectStore(storeName).clear();
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error("Não foi possível limpar o armazenamento local."));
    tx.onabort = () => reject(tx.error || new Error("A limpeza do armazenamento foi interrompida."));
  });
}

async function clearAccountData() {
  await Promise.all(["visits", "clients", "technicians", "supervisors", "queue"].map(dbClear));
}

async function applyBootstrap(data) {
  const [localVisits, localQueue] = await Promise.all([dbGetAll("visits"), dbGetAll("queue")]);
  const pendingIds = new Set(localQueue.filter(item => item.state === "aguardando").map(item => item.visitId));
  const localById = new Map(localVisits.map(visit => [visit.id, visit]));
  const remoteIds = new Set(data.visits.map(visit => visit.id));
  const mergedVisits = data.visits.map(visit => pendingIds.has(visit.id) && localById.has(visit.id) ? localById.get(visit.id) : visit);
  localVisits.forEach(visit => {
    if (pendingIds.has(visit.id) && !remoteIds.has(visit.id)) mergedVisits.push(visit);
  });
  await Promise.all(["visits", "clients", "technicians", "supervisors"].map(dbClear));
  await Promise.all([
    dbPutMany("visits", mergedVisits),
    dbPutMany("clients", data.clients),
    dbPutMany("technicians", data.technicians),
    dbPutMany("supervisors", data.supervisors)
  ]);
  state.remoteVisitIds = remoteIds;
  state.dataSource = "cloudflare-d1";
  await dbSetMeta("dataSource", state.dataSource);
  await refreshLocalData();
}

async function loadRemoteData() {
  const data = await fetchBootstrap();
  if (!data) return false;
  await applyBootstrap(data);
  return true;
}

async function loadManagedUsers() {
  if (!state.currentUser || !state.currentUser.isAdmin) throw new Error("Apenas o administrador principal pode ver os acessos.");
  const result = await apiRequest("/api/users");
  state.managedUsers = Array.isArray(result.users) ? result.users : [];
}

async function clearLocalSession() {
  const pending = (await dbGetAll("queue")).filter(item => item.state === "aguardando");
  if (pending.length) {
    if (isOffline()) throw new Error("Há alterações aguardando envio. Conecte-se e sincronize antes de sair para manter os dados.");
    const synced = await syncPendingQueue({ silent: false });
    if (!synced || (await dbGetAll("queue")).some(item => item.state === "aguardando")) throw new Error("Ainda existem alterações pendentes. Tente sincronizar antes de sair.");
  }
  if (state.token && !isOffline()) {
    try { await apiRequest("/api/logout", { method: "POST", body: {} }); } catch { /* sessão expira no servidor */ }
  }
  state.role = null;
  state.userId = null;
  state.token = null;
  state.apiBase = API_BASE;
  state.currentUser = null;
  state.currentVisitId = null;
  state.remoteVisitIds = new Set();
  state.managedUsers = [];
  await clearAccountData();
  await dbSetMeta("session", null);
  state.view = "login";
  render();
}

async function refreshLocalData() {
  const results = await Promise.all([
    dbGetAll("visits"), dbGetAll("clients"), dbGetAll("technicians"),
    dbGetAll("supervisors"), dbGetAll("queue")
  ]);
  state.visits = results[0].sort((a, b) => (a.scheduledDate + a.time).localeCompare(b.scheduledDate + b.time));
  state.clients = results[1];
  state.technicians = results[2];
  state.supervisors = results[3];
  state.queue = results[4];
}

const syncTimers = new Map();
const evidenceObjectUrls = new Map();

async function syncVisitToCloud(visit) {
  if (!state.token || isOffline()) throw new Error("Sem conexão. A alteração continua guardada neste aparelho.");
  const payload = { ...visit };
  delete payload.evidence;
  delete payload.localOnly;
  const exists = state.remoteVisitIds.has(visit.id);
  await apiRequest(exists ? "/api/visits/" + encodeURIComponent(visit.id) : "/api/visits", {
    method: exists ? "PUT" : "POST",
    body: payload
  });
  state.remoteVisitIds.add(visit.id);
  for (const photo of visit.evidence || []) {
    if (photo.kind !== "data" || !photo.dataUrl) continue;
    const uploaded = await apiRequest("/api/visits/" + encodeURIComponent(visit.id) + "/evidence", {
      method: "POST",
      body: { id: photo.id, name: photo.name, contentType: photo.mime || "image/jpeg", dataUrl: photo.dataUrl }
    });
    photo.kind = "r2";
    photo.contentType = uploaded.evidence.contentType;
    photo.name = uploaded.evidence.name;
    delete photo.dataUrl;
    delete photo.mime;
  }
  await apiRequest("/api/visits/" + encodeURIComponent(visit.id) + "/evidence/sync", {
    method: "PUT",
    body: { evidenceIds: (visit.evidence || []).filter(item => item.kind === "r2" || item.kind === "sprite").map(item => item.id) }
  });
  visit.updatedAt = new Date().toISOString();
  await dbPut("visits", visit);
  const index = state.visits.findIndex(item => item.id === visit.id);
  if (index >= 0) state.visits[index] = visit;
  return visit;
}

async function syncPendingQueue(options = {}) {
  if (state.syncing || !state.token || isOffline()) return false;
  state.syncing = true;
  let synced = 0;
  try {
    const pending = (await dbGetAll("queue")).filter(item => item.state === "aguardando");
    for (const item of pending) {
      const visit = await dbGet("visits", item.visitId);
      if (!visit) continue;
      await syncVisitToCloud(visit);
      await dbPut("queue", { ...item, state: "sincronizado", label: "Gravado no Cloudflare", updatedAt: new Date().toISOString(), syncedAt: new Date().toISOString() });
      synced += 1;
    }
    await refreshLocalData();
    if (synced) {
      const line = document.getElementById("autosave-line");
      if (line) line.textContent = "Gravado no banco da operação · " + state.lastSave;
      if (!options.silent) showToast(synced + (synced === 1 ? " visita sincronizada" : " visitas sincronizadas") + " com o Cloudflare.", "success");
      updateQueueBadges();
      if (state.view === "queue") render();
    }
    return true;
  } catch (error) {
    state.apiStatus = error.status === 401 ? "expired" : "unavailable";
    if (!options.silent) showToast(error.message || "A sincronização não foi concluída.", "error");
    return false;
  } finally {
    state.syncing = false;
  }
}

function scheduleRemoteSync(visitId) {
  const oldTimer = syncTimers.get(visitId);
  if (oldTimer) clearTimeout(oldTimer);
  syncTimers.set(visitId, setTimeout(() => {
    syncTimers.delete(visitId);
    syncPendingQueue({ silent: true });
  }, 900));
}

async function saveLocalVisit(visit, label) {
  const updated = Object.assign({}, visit, { updatedAt: new Date().toISOString() });
  delete updated._saveTimer;
  await dbPut("visits", updated);
  const operationKey = "visit:" + updated.id;
  const existing = await dbGet("queue", operationKey);
  const now = new Date().toISOString();
  const recentlyUpdated = existing && Date.now() - new Date(existing.updatedAt).getTime() < 1200;
  const queueItem = {
    operationKey,
    visitId: updated.id,
    label: label || "Visita atualizada",
    state: "aguardando",
    changes: existing ? existing.changes + (recentlyUpdated ? 0 : 1) : 1,
    createdAt: existing ? existing.createdAt : now,
    updatedAt: now,
    syncedAt: null
  };
  await dbPut("queue", queueItem);
  const index = state.visits.findIndex(item => item.id === updated.id);
  if (index >= 0) state.visits[index] = updated;
  else state.visits.push(updated);
  state.queue = await dbGetAll("queue");
  state.lastSave = new Date().toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
  if (state.token && !isOffline()) scheduleRemoteSync(updated.id);
  return updated;
}

function showToast(message, type) {
  let region = document.getElementById("toast-region");
  if (!region) {
    region = document.createElement("div");
    region.id = "toast-region";
    region.className = "toast-region";
    region.setAttribute("aria-live", "assertive");
    root.appendChild(region);
  }
  const toast = document.createElement("div");
  toast.className = "toast " + (type || "");
  toast.textContent = message;
  region.appendChild(toast);
  setTimeout(() => toast.remove(), 3800);
}

function rerenderAtCurrentPosition() {
  const y = window.scrollY;
  render();
  window.scrollTo({ top: y, behavior: "auto" });
}

function rerenderFilterAndRestoreFocus(target) {
  const name = target.dataset.filter;
  const start = typeof target.selectionStart === "number" ? target.selectionStart : null;
  const end = typeof target.selectionEnd === "number" ? target.selectionEnd : null;
  const y = window.scrollY;
  render();
  const next = root.querySelector('[data-filter="' + name + '"]');
  if (next) {
    next.focus();
    if (start !== null && typeof next.setSelectionRange === "function") next.setSelectionRange(start, end);
  }
  window.scrollTo({ top: y, behavior: "auto" });
}

function updateQueueBadges() {
  const count = pendingQueueCount();
  root.querySelectorAll('.sidebar .nav-item[data-view="queue"], .mobile-nav button[data-view="queue"]').forEach(button => {
    let badge = button.querySelector(".nav-badge");
    if (!count) {
      if (badge) badge.remove();
      return;
    }
    if (!badge) {
      badge = document.createElement("span");
      badge.className = "nav-badge";
      button.appendChild(badge);
    }
    badge.textContent = String(count);
  });
}

function scheduleAutoSave(visit) {
  const line = document.getElementById("autosave-line");
  if (line) line.textContent = "Salvando no aparelho…";
  if (visit._saveTimer) clearTimeout(visit._saveTimer);
  visit._saveTimer = setTimeout(async () => {
    try {
      const clean = Object.assign({}, visit);
      delete clean._saveTimer;
      await saveLocalVisit(clean, "Checklist ou observação atualizada");
      const currentLine = document.getElementById("autosave-line");
      if (currentLine) currentLine.textContent = "Alterações guardadas · " + state.lastSave;
      updateQueueBadges();
    } catch (error) {
      const currentLine = document.getElementById("autosave-line");
      if (currentLine) currentLine.textContent = "Não foi possível salvar. Tente novamente.";
    }
  }, 260);
}

function updateCurrentVisit(mutator) {
  const visit = state.visits.find(item => item.id === state.currentVisitId);
  if (!visit) return null;
  mutator(visit);
  return visit;
}

function getCurrentVisit() {
  return state.visits.find(item => item.id === state.currentVisitId) || null;
}

function showValidation(messages) {
  const box = document.getElementById("visit-validation");
  if (!box) {
    showToast(messages.join(" "), "error");
    return;
  }
  box.innerHTML = "<strong>Antes de continuar, ajuste:</strong><ul>" + messages.map(message => "<li>" + escapeHtml(message) + "</li>").join("") + "</ul>";
  box.classList.add("show");
  box.scrollIntoView({ behavior: "smooth", block: "nearest" });
}

function validateVisit(visit, targetStatus) {
  const errors = [];
  if (!visit) return ["A visita não está disponível neste aparelho."];
  if (targetStatus === "concluida") {
    const missing = (visit.checklist || []).filter(item => item.required !== false && !item.answer);
    if (missing.length) errors.push("Responda os itens obrigatórios do checklist: " + missing.map(item => item.label).join("; ") + ".");
    const adjustments = (visit.checklist || []).filter(item => item.answer === "ajuste");
    if (adjustments.length) errors.push("Há item marcado como ajuste. Use “Registrar pendência” para encaminhar esse resultado.");
  }
  if (targetStatus === "com_pendencia" && String(visit.observation || "").trim().length < 8) {
    errors.push("Descreva a pendência com pelo menos 8 caracteres na observação.");
  }
  if (targetStatus === "concluida" && !visit.title) errors.push("A atividade precisa ter um título.");
  return errors;
}

async function setSession(user, token) {
  const existing = await dbMeta("session", null);
  if (existing && existing.user && existing.user.id !== user.id) {
    const pending = (await dbGetAll("queue")).filter(item => item.state === "aguardando");
    if (pending.length) throw new Error("Este aparelho ainda tem alterações pendentes de outra conta. Entre com a conta anterior e sincronize antes de trocar.");
    await clearAccountData();
  } else if (!existing || !existing.user) {
    await clearAccountData();
  }
  state.token = token;
  state.apiBase = state.apiBase || API_BASE;
  state.currentUser = user;
  state.role = user.role;
  state.userId = user.role === "technician" ? user.technicianId : (user.profileId || user.id);
  state.view = "dashboard";
  state.currentVisitId = null;
  state.filters = { range: "today", status: "all", priority: "all", query: "" };
  await dbSetMeta("session", { token, user, apiBase: state.apiBase });
}

function defaultChecklist(category, visitId) {
  const lists = {
    Climatização: ["Estado visual do equipamento", "Filtros, dreno e conexões conferidos", "Funcionamento e temperatura verificados", "Área limpa e segura ao finalizar"],
    Elétrica: ["Identificação do circuito conferida", "Cabos e conexões avaliados", "Proteções e disjuntores verificados", "Área sinalizada e organizada"],
    Hidráulica: ["Conexões sem vazamentos", "Pressão e fluxo verificados", "Válvulas avaliadas", "Área seca e organizada"],
    Segurança: ["Acesso e sinalização conferidos", "Lacre e integridade avaliados", "Validade ou calibração verificadas", "Equipamento registrado por imagem"],
    "Energia solar": ["Módulos sem danos aparentes", "Conectores e cabos avaliados", "Inversor conferido", "Área de trabalho segura"],
    Elevadores: ["Portas e sensores testados", "Nivelamento dos pavimentos verificado", "Comunicação interna testada", "Acesso técnico organizado"],
    Instalações: ["Estado visual registrado", "Fixações e conexões avaliadas", "Funcionamento verificado", "Área organizada ao finalizar"]
  };
  const items = lists[category] || lists.Instalações;
  return items.map((label, index) => ({ id: visitId + "-c" + (index + 1), label, required: true, answer: null, note: "" }));
}

function switchView(view) {
  if (view === "dashboard" || view === "visits" || view === "supervisor" || view === "queue" || view === "users") {
    state.view = view;
    state.currentVisitId = null;
    if (view === "dashboard") state.filters.range = "today";
    if (view === "visits") state.filters.range = "all";
    render();
  }
}

function showNewValidation(messages) {
  const box = document.getElementById("new-validation");
  if (!box) {
    showToast(messages.join(" "), "error");
    return;
  }
  box.innerHTML = "<strong>Revise os campos:</strong><ul>" + messages.map(message => "<li>" + escapeHtml(message) + "</li>").join("") + "</ul>";
  box.classList.add("show");
  box.scrollIntoView({ behavior: "smooth", block: "nearest" });
}

function escapeCsv(value) {
  let text = String(value == null ? "" : value);
  if (/^[=+\-@\t\r]/.test(text)) text = "'" + text;
  return '"' + text.replace(/"/g, '""') + '"';
}

function downloadCsv() {
  const headers = ["ID", "Cliente", "Endereço", "Cidade", "Técnico", "Atividade", "Categoria", "Data", "Início", "Prazo", "Prioridade", "Status", "Checklist respondido", "Checklist total", "Observações", "Quantidade de evidências", "Revisão", "Atualizado em"];
  const rows = state.visits.map(visit => {
    const client = clientFor(visit);
    const tech = technicianFor(visit);
    const progress = requiredProgress(visit);
    return [
      visit.id, client.name, client.address, client.city + "–" + client.state, tech.name, visit.title, visit.category,
      visit.scheduledDate, visit.time, visit.dueTime, priorityLabel(visit.priority), statusLabel(visit.status),
      progress.done, progress.total, visit.observation || "", (visit.evidence || []).length, reviewLabel(visit.reviewStatus),
      visit.updatedAt || ""
    ].map(escapeCsv).join(",");
  });
  const csv = "\uFEFF" + [headers.map(escapeCsv).join(","), ...rows].join("\r\n");
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = "remanencia-registros-" + todayKey() + ".csv";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1200);
  showToast("CSV gerado no aparelho com " + rows.length + " registros.", "success");
}

async function imageToDataUrl(file) {
  if (!file.type || !file.type.startsWith("image/")) throw new Error("Escolha um arquivo de imagem.");
  if (file.size > 12 * 1024 * 1024) throw new Error("Cada imagem precisa ter até 12 MB antes da compressão.");
  const source = await new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const image = new Image();
    image.onload = () => { URL.revokeObjectURL(url); resolve(image); };
    image.onerror = () => { URL.revokeObjectURL(url); reject(new Error("Não foi possível abrir esta imagem.")); };
    image.src = url;
  });
  const limit = 1500;
  const scale = Math.min(1, limit / Math.max(source.naturalWidth, source.naturalHeight));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(source.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(source.naturalHeight * scale));
  const context = canvas.getContext("2d");
  context.drawImage(source, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL("image/jpeg", .8);
}

async function addEvidenceFiles(input) {
  const visit = getCurrentVisit();
  if (!visit) return;
  const files = Array.from(input.files || []);
  const room = Math.max(0, 6 - (visit.evidence || []).length);
  if (!files.length) return;
  if (files.length > room) showToast("É possível anexar até 6 imagens por visita.", "error");
  const chosen = files.slice(0, room);
  try {
    for (const file of chosen) {
      const dataUrl = await imageToDataUrl(file);
      visit.evidence = visit.evidence || [];
      visit.evidence.push({
        id: makeId("EV"),
        kind: "data",
        name: file.name || "Foto de campo",
        mime: "image/jpeg",
        dataUrl,
        createdAt: new Date().toISOString()
      });
    }
    await saveLocalVisit(visit, "Evidência anexada");
    render();
    showToast(chosen.length + (chosen.length === 1 ? " imagem adicionada" : " imagens adicionadas") + " à visita.", "success");
  } catch (error) {
    showToast(error.message || "Não foi possível anexar a imagem.", "error");
  }
  input.value = "";
}

async function submitNewVisit(form) {
  const data = new FormData(form);
  const title = String(data.get("title") || "").trim();
  const clientId = String(data.get("clientId") || "");
  const category = String(data.get("category") || "Instalações");
  const scheduledDate = String(data.get("scheduledDate") || "");
  const time = String(data.get("time") || "");
  const dueTime = String(data.get("dueTime") || "");
  const instructions = String(data.get("instructions") || "").trim();
  const errors = [];
  if (title.length < 5) errors.push("Atividade: informe pelo menos 5 caracteres.");
  if (!clientId || !state.clients.some(client => client.id === clientId)) errors.push("Selecione um cliente.");
  if (!scheduledDate) errors.push("Informe a data da visita.");
  if (!time || !dueTime) errors.push("Informe o início e o prazo.");
  if (scheduledDate === todayKey() && dueTime <= time) errors.push("O prazo deve ser depois do horário de início.");
  if (instructions.length < 10) errors.push("Descreva instruções com pelo menos 10 caracteres.");
  if (errors.length) {
    showNewValidation(errors);
    return;
  }
  const id = makeId("VIS");
  const visit = {
    id,
    clientId,
    technicianId: state.userId,
    title,
    category,
    scheduledDate,
    time,
    dueTime,
    priority: String(data.get("priority") || "normal"),
    status: "pendente",
    reviewStatus: "nao_enviado",
    instructions,
    checklist: defaultChecklist(category, id),
    observation: "",
    evidence: [],
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  };
  await saveLocalVisit(visit, "Nova visita criada");
  state.currentVisitId = id;
  state.view = "detail";
  render();
  showToast("Visita adicionada ao seu roteiro.", "success");
}

async function applyReview(id, decision) {
  const visit = state.visits.find(item => item.id === id);
  const field = document.getElementById("review-note");
  const note = field ? field.value.trim() : "";
  if (!visit) return;
  if (decision === "ajuste" && note.length < 8) {
    showToast("Escreva uma orientação com pelo menos 8 caracteres antes de solicitar ajuste.", "error");
    if (field) field.focus();
    return;
  }
  await apiRequest("/api/visits/" + encodeURIComponent(id) + "/review", {
    method: "POST",
    body: { decision: decision === "aprovar" ? "approve" : "request-adjustment", note }
  });
  await loadRemoteData();
  render();
  showToast(decision === "aprovar" ? "Registro aprovado no banco da operação." : "Ajuste enviado à equipe de campo.", "success");
}

root.addEventListener("click", async event => {
  const viewButton = event.target.closest("[data-view]");
  const actionButton = event.target.closest("[data-action]");
  if (viewButton && !actionButton) {
    let nextView = viewButton.dataset.view;
    if (nextView === "supervisor" && state.role !== "supervisor") return;
    if (nextView === "users") {
      if (!state.currentUser || !state.currentUser.isAdmin) return;
      try { await loadManagedUsers(); } catch (error) { showToast(error.message, "error"); return; }
    }
    switchView(nextView);
    return;
  }
  if (!actionButton) return;
  const action = actionButton.dataset.action;
  const visitId = actionButton.dataset.id;
  try {
    if (action === "demo-profile") {
      const email = document.getElementById("login-email");
      const password = document.getElementById("login-password");
      if (!DEMO_API_BASE || !email || !password) return;
      state.apiBase = DEMO_API_BASE;
      email.value = actionButton.dataset.email || "";
      password.value = DEMO_PASSWORD;
      root.querySelectorAll(".demo-login-profile").forEach(button => button.setAttribute("aria-pressed", button === actionButton ? "true" : "false"));
      const note = document.getElementById("demo-access-note");
      if (note) note.textContent = "E-mail e senha de demonstração preenchidos.";
      return;
    }
    if (action === "logout") {
      await clearLocalSession();
      history.replaceState({}, "", "/?login=1");
      return;
    }
    if (action === "manage-users" || action === "reload-users") {
      await loadManagedUsers();
      state.view = "users";
      render();
      return;
    }
    if (action === "toggle-user") {
      const active = actionButton.dataset.active === "true";
      await apiRequest("/api/users/" + encodeURIComponent(visitId) + "/active", { method: "PATCH", body: { active } });
      await loadManagedUsers();
      render();
      showToast(active ? "Acesso ativado." : "Acesso desativado e sessões encerradas.", "success");
      return;
    }
    if (action === "sync-now") {
      await syncPendingQueue({ silent: false });
      render();
      return;
    }
    if (action === "open-visit") {
      state.currentVisitId = visitId;
      state.view = "detail";
      render();
      return;
    }
    if (action === "back-to-visits") {
      switchView("visits");
      return;
    }
    if (action === "new-visit") {
      if (state.role !== "technician") return;
      state.view = "new";
      render();
      return;
    }
    if (action === "range") {
      state.filters.range = actionButton.dataset.range || "today";
      rerenderAtCurrentPosition();
      return;
    }
    if (action === "check-answer") {
      if (!actionButton.dataset.item || !actionButton.dataset.answer) return;
      const visit = updateCurrentVisit(record => {
        const item = (record.checklist || []).find(entry => entry.id === actionButton.dataset.item);
        if (item) item.answer = item.answer === actionButton.dataset.answer ? null : actionButton.dataset.answer;
      });
      if (visit) {
        scheduleAutoSave(visit);
        rerenderAtCurrentPosition();
      }
      return;
    }
    if (action === "save-progress") {
      const visit = state.visits.find(item => item.id === visitId);
      if (!visit) return;
      visit.status = "em_andamento";
      if (visit.reviewStatus === "ajuste_solicitado") visit.reviewStatus = "nao_enviado";
      await saveLocalVisit(visit, "Progresso salvo localmente");
      render();
      showToast("Progresso registrado.", "success");
      return;
    }
    if (action === "complete-visit") {
      const visit = state.visits.find(item => item.id === visitId);
      const errors = validateVisit(visit, "concluida");
      if (errors.length) {
        showValidation(errors);
        return;
      }
      visit.status = "concluida";
      visit.reviewStatus = "aguardando";
      await saveLocalVisit(visit, "Visita concluída; aguarda sincronização");
      render();
      showToast("Visita concluída e enviada para revisão.", "success");
      return;
    }
    if (action === "mark-issue") {
      const visit = state.visits.find(item => item.id === visitId);
      const errors = validateVisit(visit, "com_pendencia");
      if (errors.length) {
        showValidation(errors);
        return;
      }
      visit.status = "com_pendencia";
      visit.reviewStatus = "aguardando";
      await saveLocalVisit(visit, "Pendência registrada; aguarda sincronização");
      render();
      showToast("Pendência registrada e enviada para revisão.", "success");
      return;
    }
    if (action === "remove-evidence") {
      const visit = getCurrentVisit();
      if (!visit) return;
      visit.evidence = (visit.evidence || []).filter((item, index) => index !== Number(actionButton.dataset.index));
      await saveLocalVisit(visit, "Evidência removida");
      rerenderAtCurrentPosition();
      showToast("Imagem removida deste registro.", "success");
      return;
    }
    if (action === "export-csv") {
      downloadCsv();
      return;
    }
    if (action === "review-approve") {
      await applyReview(visitId, "aprovar");
      return;
    }
    if (action === "review-adjust") {
      await applyReview(visitId, "ajuste");
      return;
    }
    if (action === "install-app") {
      if (state.installPrompt) {
        await state.installPrompt.prompt();
        state.installPrompt = null;
        render();
      } else {
        showToast("Abra o menu do navegador e escolha Instalar app ou Adicionar à tela de início.", "");
      }
      return;
    }
  } catch (error) {
    showToast(error && error.message ? error.message : "Não foi possível concluir esta ação.", "error");
  }
});

root.addEventListener("input", event => {
  const target = event.target;
  if (target.id === "login-email") {
    state.apiBase = API_BASE;
    const password = document.getElementById("login-password");
    if (password) password.value = "";
    root.querySelectorAll(".demo-login-profile").forEach(button => button.setAttribute("aria-pressed", "false"));
    const note = document.getElementById("demo-access-note");
    if (note) note.textContent = "Digite as credenciais da sua conta de produção.";
    return;
  }
  if (target.dataset.filter === "query") {
    state.filters.query = target.value;
    rerenderFilterAndRestoreFocus(target);
    return;
  }
  const visit = getCurrentVisit();
  if (!visit) return;
  if (target.dataset.field === "observation") {
    visit.observation = target.value;
    const counter = document.getElementById("observation-count");
    if (counter) counter.textContent = target.value.length + " / 1.600";
    scheduleAutoSave(visit);
    return;
  }
  if (target.dataset.checkNote) {
    const item = (visit.checklist || []).find(entry => entry.id === target.dataset.checkNote);
    if (item) {
      item.note = target.value;
      scheduleAutoSave(visit);
    }
  }
});

root.addEventListener("change", async event => {
  const target = event.target;
  if (target.id === "account-role") {
    const technicianField = document.getElementById("account-tech");
    if (technicianField) {
      technicianField.required = target.value === "technician";
      technicianField.disabled = target.value !== "technician";
    }
    return;
  }
  if (target.dataset.filter) {
    state.filters[target.dataset.filter] = target.value;
    rerenderAtCurrentPosition();
    return;
  }
  if (target.id === "evidence-input") {
    await addEvidenceFiles(target);
  }
});

root.addEventListener("submit", async event => {
  const formId = event.target.id;
  if (!["login-form", "create-user-form", "new-visit-form"].includes(formId)) return;
  event.preventDefault();
  const form = event.target;
  if (!form.reportValidity()) return;
  if (formId === "login-form") {
    const formData = new FormData(form);
    const errorBox = document.getElementById("login-error");
    const submit = form.querySelector('[type="submit"]');
    if (errorBox) errorBox.textContent = "";
    if (submit) { submit.disabled = true; submit.textContent = "Validando acesso…"; }
    try {
      const result = await apiRequest("/api/login", {
        method: "POST",
        auth: false,
        body: { email: String(formData.get("email") || "").trim(), password: String(formData.get("password") || "") }
      });
      await setSession(result.user, result.token);
      if (!(await loadRemoteData())) throw new Error("Não foi possível carregar os registros da operação.");
      await syncPendingQueue({ silent: true });
      state.view = "dashboard";
      history.replaceState({}, "", "/?login=1");
      render();
      showToast("Acesso autorizado. Dados carregados do Cloudflare.", "success");
    } catch (error) {
      if (errorBox) errorBox.textContent = error.message || "Não foi possível entrar. Confira suas credenciais e a conexão.";
      if (submit) { submit.disabled = false; submit.textContent = "Entrar com segurança"; }
    }
    return;
  }
  if (formId === "create-user-form") {
    const formData = new FormData(form);
    const errorBox = document.getElementById("account-error");
    if (errorBox) errorBox.textContent = "";
    try {
      await apiRequest("/api/users", {
        method: "POST",
        body: {
          name: String(formData.get("name") || "").trim(),
          email: String(formData.get("email") || "").trim(),
          password: String(formData.get("password") || ""),
          role: String(formData.get("role") || "technician"),
          technicianId: String(formData.get("technicianId") || "")
        }
      });
      await loadManagedUsers();
      render();
      showToast("Acesso da equipe criado.", "success");
    } catch (error) {
      if (errorBox) errorBox.textContent = error.message || "Não foi possível criar o acesso.";
    }
    return;
  }
  if (!form.reportValidity()) {
    showNewValidation(["Confira os campos obrigatórios destacados pelo navegador."]);
    return;
  }
  try {
    await submitNewVisit(form);
  } catch (error) {
    showToast(error && error.message ? error.message : "Não foi possível criar a visita.", "error");
  }
});

window.addEventListener("beforeinstallprompt", event => {
  event.preventDefault();
  state.installPrompt = event;
  if (state.userId) render();
});
window.addEventListener("appinstalled", () => {
  state.installPrompt = null;
  showToast("Remanência foi adicionada ao aparelho.", "success");
});
window.addEventListener("online", async () => {
  if (!state.token) return;
  try {
    const synced = await syncPendingQueue({ silent: true });
    await loadRemoteData();
    if (state.apiStatus === "expired") {
      state.token = null;
      state.currentUser = null;
      state.role = null;
      state.userId = null;
      state.view = "login";
      render();
      showToast("Sua sessão expirou. Entre novamente para enviar as alterações pendentes.", "error");
      return;
    }
    if (!synced) showToast("A conexão voltou. Algumas alterações continuam aguardando envio.", "");
  } catch (error) {
    if (error.status === 401) {
      state.token = null;
      state.currentUser = null;
      state.role = null;
      state.userId = null;
      state.view = "login";
      showToast("Sua sessão expirou. Entre novamente para enviar as alterações pendentes.", "error");
    }
  }
  render();
});
window.addEventListener("offline", () => render());

async function initialize() {
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("/sw.js").catch(() => {});
  }
  if (!IS_LOGIN_ENTRY) {
    renderLanding();
    return;
  }
  try {
    await openDatabase();
    state.persistGranted = await dbMeta("persistGranted", false);
    const session = await dbMeta("session", null);
    if (session && session.token && session.user && session.user.id) {
      state.apiBase = session.apiBase === DEMO_API_BASE ? DEMO_API_BASE : API_BASE;
      state.token = session.token;
      state.currentUser = session.user;
      state.role = session.user.role;
      state.userId = session.user.role === "technician" ? session.user.technicianId : (session.user.profileId || session.user.id);
      state.view = "dashboard";
      if (!isOffline()) {
        try {
          const current = await apiRequest("/api/me");
          state.currentUser = current.user;
          state.role = current.user.role;
          state.userId = current.user.role === "technician" ? current.user.technicianId : (current.user.profileId || current.user.id);
          await dbSetMeta("session", { token: state.token, user: current.user, apiBase: state.apiBase });
          await loadRemoteData();
          await syncPendingQueue({ silent: true });
        } catch (error) {
          if (error.status === 401) {
            state.token = null;
            state.currentUser = null;
            state.role = null;
            state.userId = null;
            state.view = "login";
          } else {
            state.apiStatus = "offline";
            await refreshLocalData();
          }
        }
      } else {
        await refreshLocalData();
        state.apiStatus = "offline";
      }
    } else {
      state.token = null;
      state.currentUser = null;
      state.role = null;
      state.userId = null;
      state.view = "login";
      await clearAccountData();
      await dbSetMeta("session", null);
    }
    if (navigator.storage && navigator.storage.persist) {
      navigator.storage.persist().then(granted => {
        state.persistGranted = !!granted;
        dbSetMeta("persistGranted", state.persistGranted).catch(() => {});
      }).catch(() => {});
    }
    render();
  } catch (error) {
    root.innerHTML = '<main class="login-screen"><section class="surface-card form-card" style="max-width:520px"><img class="brand-lockup" src="/assets/remanencia-logo.png" alt="Remanência"><h1 style="margin-top:24px">Não foi possível abrir o sistema.</h1><p class="muted">Este navegador precisa permitir o armazenamento seguro do aplicativo. Reabra a página em uma janela normal.</p><button class="btn btn-primary" type="button" data-action="reload">Tentar novamente</button><p><a href="/">Voltar à página do produto</a></p></section></main>';
  }
}

initialize();
