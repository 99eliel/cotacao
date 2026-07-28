import { auth, db, firebaseConfig } from "./firebase-config.js";
import { initializeApp, deleteApp } from "https://www.gstatic.com/firebasejs/12.11.0/firebase-app.js";
import {
  onAuthStateChanged,
  signInWithEmailAndPassword,
  signOut,
  createUserWithEmailAndPassword,
  sendPasswordResetEmail,
  getAuth,
  setPersistence,
  inMemoryPersistence,
  deleteUser
} from "https://www.gstatic.com/firebasejs/12.11.0/firebase-auth.js";
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  setDoc,
  updateDoc,
  writeBatch,
  serverTimestamp,
  Timestamp
} from "https://www.gstatic.com/firebasejs/12.11.0/firebase-firestore.js";

const APP_VERSION = "4.0.0";
const ADMIN_PROFILE = "admin";
const MANAGER_PROFILE = "gestor";
const PERMISSION_KEYS = ["cotacoes", "lojas", "produtos", "fornecedores"];
const state = {
  admin: null,
  adminProfile: null,
  stores: [],
  users: [],
  products: [],
  suppliers: [],
  quotes: [],
  invites: [],
  currentQuoteId: null,
  quoteFilter: "all",
  confirmAction: null,
  installPrompt: null
};

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const inviteToken = new URLSearchParams(window.location.search).get("convite");

const screens = {
  loading: $("#loading-screen"),
  login: $("#login-view"),
  admin: $("#admin-view"),
  supplier: $("#supplier-view")
};

function showOnlyScreen(name) {
  Object.entries(screens).forEach(([key, element]) => element.classList.toggle("hidden", key !== name));
}

function toast(message, type = "default") {
  const element = document.createElement("div");
  element.className = `toast ${type}`;
  element.textContent = message;
  $("#toast-container").appendChild(element);
  window.setTimeout(() => element.remove(), 3800);
}

function setButtonLoading(button, loading, loadingText = "Salvando...") {
  if (!button) return;
  if (loading) {
    button.dataset.originalText = button.textContent;
    button.textContent = loadingText;
    button.disabled = true;
  } else {
    button.textContent = button.dataset.originalText || button.textContent;
    button.disabled = false;
  }
}

function escapeHtml(value = "") {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function normalizeText(value = "") {
  return String(value).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
}

function parseMoney(value) {
  const number = Number(String(value ?? "").replace(",", "."));
  return Number.isFinite(number) ? number : 0;
}

function formatMoney(value) {
  return new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(Number(value || 0));
}

function calculateTax(unitPrice, percent = 0, fixed = 0) {
  const base = Math.max(0, Number(unitPrice || 0));
  const rate = Math.max(0, Number(percent || 0));
  const fixedValue = Math.max(0, Number(fixed || 0));
  return (base * rate / 100) + fixedValue;
}

function calculateRealUnitCost(unitPrice, percent = 0, fixed = 0) {
  return Math.max(0, Number(unitPrice || 0)) + calculateTax(unitPrice, percent, fixed);
}

function toDate(value) {
  if (!value) return null;
  if (value instanceof Date) return value;
  if (typeof value.toDate === "function") return value.toDate();
  if (value.seconds) return new Date(value.seconds * 1000);
  return new Date(value);
}

function formatDate(value, withTime = false) {
  const date = toDate(value);
  if (!date || Number.isNaN(date.getTime())) return "Não informado";
  return new Intl.DateTimeFormat("pt-BR", withTime
    ? { dateStyle: "short", timeStyle: "short" }
    : { dateStyle: "short" }
  ).format(date);
}

function toDateTimeLocal(date) {
  const value = date instanceof Date ? date : new Date(date);
  const offset = value.getTimezoneOffset();
  return new Date(value.getTime() - offset * 60_000).toISOString().slice(0, 16);
}

function randomToken() {
  const randomBytes = new Uint8Array(20);
  crypto.getRandomValues(randomBytes);
  const suffix = [...randomBytes].map(byte => byte.toString(16).padStart(2, "0")).join("");
  return `${crypto.randomUUID()}-${suffix}`;
}

function inviteUrl(token) {
  return `${window.location.origin}${window.location.pathname}?convite=${encodeURIComponent(token)}`;
}

function friendlyAuthError(error) {
  const messages = {
    "auth/invalid-credential": "E-mail ou senha incorretos.",
    "auth/user-disabled": "Esta conta foi desativada.",
    "auth/too-many-requests": "Muitas tentativas. Aguarde um pouco e tente novamente.",
    "auth/network-request-failed": "Falha de conexão. Verifique sua internet."
  };
  return messages[error?.code] || "Não foi possível entrar. Confira os dados e tente novamente.";
}

function initials(name = "Administrador") {
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map(part => part[0]).join("").toUpperCase();
}

function isAdminUser() {
  return state.adminProfile?.perfil === ADMIN_PROFILE && state.adminProfile?.ativo === true;
}

function hasPermission(permission) {
  if (!state.adminProfile?.ativo) return false;
  if (isAdminUser()) return true;
  return state.adminProfile?.perfil === MANAGER_PROFILE && state.adminProfile?.permissoes?.[permission] === true;
}

function permissionLabel(key) {
  return ({ cotacoes: "Cotações", lojas: "Lojas", produtos: "Produtos", fornecedores: "Fornecedores" })[key] || key;
}

function applyAccessControl() {
  const pagePermissions = { quotes: "cotacoes", stores: "lojas", products: "produtos", suppliers: "fornecedores" };
  $$(".nav-item[data-page]").forEach(button => {
    const page = button.dataset.page;
    if (page === "dashboard") {
      button.classList.remove("hidden");
      return;
    }
    if (page === "users") {
      button.classList.toggle("hidden", !isAdminUser());
      return;
    }
    button.classList.toggle("hidden", !hasPermission(pagePermissions[page]));
  });
  $$('[data-admin-only]').forEach(element => element.classList.toggle("hidden", !isAdminUser()));
  $("#dashboard-new-quote")?.closest(".action-card")?.classList.toggle("hidden", !hasPermission("cotacoes"));
}

function quoteStatusLabel(status) {
  return ({ aberta: "Aberta", analise: "Em análise", finalizada: "Finalizada", cancelada: "Cancelada" })[status] || "Rascunho";
}

function quoteStatusClass(status) {
  return ({ aberta: "open", analise: "analysis", finalizada: "finished", cancelada: "inactive" })[status] || "draft";
}

function inviteStatusLabel(status) {
  return ({ pendente: "Aguardando", rascunho: "Rascunho salvo", enviada: "Respondida", bloqueado: "Finalizada", cancelado: "Cancelada" })[status] || "Aguardando";
}

function inviteStatusClass(status) {
  return ({ pendente: "neutral", rascunho: "draft", enviada: "active", bloqueado: "finished", cancelado: "inactive" })[status] || "neutral";
}

function isSubmittedInvite(invite) {
  if (invite?.status === "enviada") return true;
  return ["bloqueado", "cancelado"].includes(invite?.status) && Boolean(invite?.enviadoEm);
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    toast("Link copiado.", "success");
  } catch {
    const input = document.createElement("textarea");
    input.value = text;
    document.body.appendChild(input);
    input.select();
    document.execCommand("copy");
    input.remove();
    toast("Link copiado.", "success");
  }
}

function openModal(modalId) {
  $("#modal-backdrop").classList.remove("hidden");
  $$(".modal").forEach(modal => modal.classList.add("hidden"));
  $(modalId).classList.remove("hidden");
}

function closeModals() {
  $("#modal-backdrop").classList.add("hidden");
  $$(".modal").forEach(modal => modal.classList.add("hidden"));
  state.confirmAction = null;
}

function confirmAction(title, message, callback) {
  $("#confirm-title").textContent = title;
  $("#confirm-message").textContent = message;
  state.confirmAction = callback;
  openModal("#confirm-modal");
}

function registerPwa() {
  if ("serviceWorker" in navigator) {
    let reloading = false;
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      if (reloading) return;
      reloading = true;
      window.location.reload();
    });
    window.addEventListener("load", async () => {
      try {
        const registration = await navigator.serviceWorker.register(`service-worker.js?v=${APP_VERSION}`, { updateViaCache: "none" });
        await registration.update();
      } catch (error) {
        console.error(error);
      }
    });
  }
  window.addEventListener("beforeinstallprompt", event => {
    event.preventDefault();
    state.installPrompt = event;
    $("#install-app-button")?.classList.remove("hidden");
  });
}

registerPwa();

if (inviteToken) {
  initSupplierPortal(inviteToken);
} else {
  initAdminAuthentication();
}

function initAdminAuthentication() {
  onAuthStateChanged(auth, async user => {
    if (!user) {
      state.admin = null;
      state.adminProfile = null;
      showOnlyScreen("login");
      return;
    }

    try {
      const profileSnapshot = await getDoc(doc(db, "usuarios", user.uid));
      const profile = profileSnapshot.exists() ? profileSnapshot.data() : null;
      if (!profile || ![ADMIN_PROFILE, MANAGER_PROFILE].includes(profile.perfil) || profile.ativo !== true) {
        await signOut(auth);
        $("#login-error").textContent = "Conta sem acesso ativo ao sistema. Procure um administrador.";
        $("#login-error").classList.remove("hidden");
        showOnlyScreen("login");
        return;
      }

      state.admin = user;
      state.adminProfile = profile;
      await initializeAdminPanel();
    } catch (error) {
      console.error(error);
      await signOut(auth).catch(() => null);
      $("#login-error").textContent = "Não foi possível validar o perfil. Confira as regras e o cadastro do administrador.";
      $("#login-error").classList.remove("hidden");
      showOnlyScreen("login");
    }
  });
}

$("#login-form").addEventListener("submit", async event => {
  event.preventDefault();
  const button = event.submitter;
  $("#login-error").classList.add("hidden");
  setButtonLoading(button, true, "Entrando...");
  try {
    await signInWithEmailAndPassword(auth, $("#login-email").value.trim(), $("#login-password").value);
  } catch (error) {
    $("#login-error").textContent = friendlyAuthError(error);
    $("#login-error").classList.remove("hidden");
  } finally {
    setButtonLoading(button, false);
  }
});

$("#toggle-password").addEventListener("click", () => {
  const input = $("#login-password");
  input.type = input.type === "password" ? "text" : "password";
});

$("#logout-button").addEventListener("click", () => signOut(auth));

async function initializeAdminPanel() {
  showOnlyScreen("admin");
  const name = state.adminProfile.nome || state.admin.displayName || "Administrador";
  $("#admin-name").textContent = name;
  const roleLabel = isAdminUser() ? "Administrador" : "Gestor";
  $("#admin-email").textContent = `${state.admin.email || state.adminProfile.email || ""} · ${roleLabel}`;
  $(".avatar").textContent = initials(name);
  applyAccessControl();
  bindAdminEventsOnce();
  await loadAdminData();
}

let adminEventsBound = false;
function bindAdminEventsOnce() {
  if (adminEventsBound) return;
  adminEventsBound = true;

  $$(".nav-item[data-page]").forEach(button => button.addEventListener("click", () => navigateTo(button.dataset.page)));
  $$('[data-go-page="quotes"]').forEach(button => button.addEventListener("click", () => navigateTo("quotes")));
  $("#dashboard-new-quote").addEventListener("click", openQuoteModal);
  $("#new-quote-button").addEventListener("click", openQuoteModal);
  $("#new-store-button").addEventListener("click", () => openStoreModal());
  $("#new-supplier-button").addEventListener("click", () => openSupplierModal());
  $("#new-product-button").addEventListener("click", () => openProductModal());
  $("#new-user-button").addEventListener("click", () => openUserModal());
  $("#back-to-quotes").addEventListener("click", () => navigateTo("quotes"));
  $("#edit-quote-button").addEventListener("click", () => openQuoteModal(state.currentQuoteId));
  $("#delete-quote-button").addEventListener("click", () => deleteQuote(state.currentQuoteId));
  $("#cancel-quote-button").addEventListener("click", () => cancelQuote(state.currentQuoteId));
  $("#print-report-button").addEventListener("click", () => window.print());
  $("#finalize-quote-button").addEventListener("click", saveQuoteResult);

  $("#store-form").addEventListener("submit", saveStore);
  $("#supplier-form").addEventListener("submit", saveSupplier);
  $("#product-form").addEventListener("submit", saveProduct);
  $("#user-form").addEventListener("submit", saveUser);
  $("#quote-form").addEventListener("submit", createQuote);
  $("#store-search").addEventListener("input", renderStores);
  $("#supplier-search").addEventListener("input", renderSuppliers);
  $("#product-search").addEventListener("input", renderProducts);
  $("#user-search").addEventListener("input", renderUsers);
  $("#quote-search").addEventListener("input", renderQuotes);
  $("#quote-store-filter").addEventListener("change", renderQuotes);
  $("#user-profile").addEventListener("change", updateUserPermissionPanel);

  $$(".filter-chip").forEach(button => button.addEventListener("click", () => {
    state.quoteFilter = button.dataset.quoteFilter;
    $$(".filter-chip").forEach(item => item.classList.toggle("active", item === button));
    renderQuotes();
  }));

  $$(".modal-close").forEach(button => button.addEventListener("click", closeModals));
  $("#modal-backdrop").addEventListener("click", event => {
    if (event.target === $("#modal-backdrop")) closeModals();
  });
  $("#confirm-action-button").addEventListener("click", async () => {
    const action = state.confirmAction;
    closeModals();
    if (action) await action();
  });

  $("#menu-button").addEventListener("click", () => $("#sidebar").classList.toggle("open"));
  $("#install-app-button").addEventListener("click", async () => {
    if (!state.installPrompt) return;
    await state.installPrompt.prompt();
    state.installPrompt = null;
    $("#install-app-button").classList.add("hidden");
  });
}

function navigateTo(page) {
  const pagePermissions = { quotes: "cotacoes", stores: "lojas", products: "produtos", suppliers: "fornecedores", "quote-detail": "cotacoes" };
  if (page === "users" && !isAdminUser()) {
    toast("Somente administradores podem gerenciar usuários.", "error");
    page = "dashboard";
  } else if (pagePermissions[page] && !hasPermission(pagePermissions[page])) {
    toast("Seu usuário não possui permissão para esta área.", "error");
    page = "dashboard";
  }
  $$(".page").forEach(section => section.classList.toggle("active", section.id === `page-${page}`));
  $$(".nav-item[data-page]").forEach(button => button.classList.toggle("active", button.dataset.page === page));
  const titles = {
    dashboard: ["Painel administrativo", "Visão geral"],
    quotes: ["Gestão de compras", "Cotações"],
    stores: ["Cadastros", "Lojas"],
    suppliers: ["Cadastros", "Fornecedores"],
    products: ["Cadastros", "Produtos"],
    users: ["Segurança e acesso", "Usuários"],
    "quote-detail": ["Análise de propostas", "Detalhes da cotação"]
  };
  const [eyebrow, title] = titles[page] || titles.dashboard;
  $("#page-eyebrow").textContent = eyebrow;
  $("#page-title").textContent = title;
  $("#sidebar").classList.remove("open");
  window.scrollTo({ top: 0, behavior: "smooth" });
}

async function loadAdminData() {
  try {
    const canQuotes = hasPermission("cotacoes");
    const canStoresRead = canQuotes || hasPermission("lojas");
    const canProductsRead = canQuotes || hasPermission("produtos");
    const canSuppliersRead = canQuotes || hasPermission("fornecedores");

    const [storesSnapshot, productsSnapshot, suppliersSnapshot, quotesSnapshot, invitesSnapshot, usersSnapshot] = await Promise.all([
      canStoresRead ? getDocs(collection(db, "lojas")) : Promise.resolve({ docs: [] }),
      canProductsRead ? getDocs(collection(db, "produtos")) : Promise.resolve({ docs: [] }),
      canSuppliersRead ? getDocs(collection(db, "fornecedores")) : Promise.resolve({ docs: [] }),
      canQuotes ? getDocs(collection(db, "cotacoes")) : Promise.resolve({ docs: [] }),
      canQuotes ? getDocs(collection(db, "convites")) : Promise.resolve({ docs: [] }),
      isAdminUser() ? getDocs(collection(db, "usuarios")) : Promise.resolve({ docs: [] })
    ]);

    state.stores = storesSnapshot.docs.map(item => ({ id: item.id, ...item.data() })).sort((a, b) => (a.nome || "").localeCompare(b.nome || ""));
    state.products = productsSnapshot.docs.map(item => ({ id: item.id, ...item.data() })).sort((a, b) => (a.nome || "").localeCompare(b.nome || ""));
    state.suppliers = suppliersSnapshot.docs.map(item => ({ id: item.id, ...item.data() })).sort((a, b) => (a.nome || "").localeCompare(b.nome || ""));
    state.quotes = quotesSnapshot.docs.map(item => ({ id: item.id, ...item.data() })).sort((a, b) => (toDate(b.criadoEm)?.getTime() || 0) - (toDate(a.criadoEm)?.getTime() || 0));
    state.invites = invitesSnapshot.docs.map(item => ({ id: item.id, ...item.data() }));
    state.users = usersSnapshot.docs.map(item => ({ id: item.id, ...item.data() })).sort((a, b) => (a.nome || a.email || "").localeCompare(b.nome || b.email || ""));

    if (canQuotes) await normalizeQuoteStatuses();
    renderAllAdmin();
  } catch (error) {
    console.error(error);
    toast("Erro ao carregar dados. Confira as regras e permissões do Firestore.", "error");
  }
}

async function normalizeQuoteStatuses() {
  const updates = [];
  for (const quote of state.quotes) {
    if (quote.status !== "aberta") continue;
    const quoteInvites = state.invites.filter(invite => invite.cotacaoId === quote.id);
    const allAnswered = quoteInvites.length > 0 && quoteInvites.every(invite => ["enviada", "bloqueado"].includes(invite.status));
    const expired = toDate(quote.prazo)?.getTime() < Date.now();
    if (allAnswered || expired) {
      quote.status = "analise";
      updates.push(updateDoc(doc(db, "cotacoes", quote.id), { status: "analise", atualizadoEm: serverTimestamp() }));
    }
  }
  await Promise.all(updates);
}

function renderAllAdmin() {
  applyAccessControl();
  renderDashboard();
  renderStores();
  renderSuppliers();
  renderProducts();
  renderQuotes();
  renderUsers();
  if (state.currentQuoteId && hasPermission("cotacoes")) renderQuoteDetail(state.currentQuoteId);
}

function renderUsers() {
  if (!$("#users-table")) return;
  if (!isAdminUser()) {
    $("#users-table").innerHTML = "";
    $("#users-empty").classList.remove("hidden");
    return;
  }
  const search = normalizeText($("#user-search")?.value);
  const filtered = state.users.filter(item => {
    const haystack = normalizeText(`${item.nome || ""} ${item.email || ""} ${item.perfil || ""}`);
    return !search || haystack.includes(search);
  });
  $("#users-table").innerHTML = filtered.map(item => {
    const permissions = item.perfil === ADMIN_PROFILE
      ? ["Acesso completo"]
      : PERMISSION_KEYS.filter(key => item.permissoes?.[key]).map(permissionLabel);
    const isSelf = item.id === state.admin?.uid;
    return `
      <tr>
        <td><div class="table-title"><strong>${escapeHtml(item.nome || "Sem nome")}${isSelf ? " (você)" : ""}</strong><span>${escapeHtml(item.email || "—")}</span></div></td>
        <td><span class="status-badge ${item.perfil === ADMIN_PROFILE ? "active" : "neutral"} profile-badge">${item.perfil === ADMIN_PROFILE ? "Administrador" : "Gestor"}</span></td>
        <td><div class="permission-badges">${permissions.length ? permissions.map(label => `<span>${escapeHtml(label)}</span>`).join("") : "<span>Sem permissões</span>"}</div></td>
        <td><span class="status-badge ${item.ativo !== false ? "active" : "inactive"}">${item.ativo !== false ? "Ativo" : "Inativo"}</span></td>
        <td><div class="actions-cell">
          <button class="mini-button" data-edit-user="${item.id}">Editar</button>
          <button class="mini-button" data-reset-user="${item.id}">Redefinir senha</button>
          <button class="mini-button ${item.ativo !== false ? "danger" : ""}" data-remove-user="${item.id}" ${isSelf ? "disabled" : ""}>${item.ativo !== false ? "Desativar" : "Reativar"}</button>
        </div></td>
      </tr>`;
  }).join("");
  $("#users-empty").classList.toggle("hidden", filtered.length > 0);
  $$('[data-edit-user]').forEach(button => button.addEventListener("click", () => openUserModal(button.dataset.editUser)));
  $$('[data-reset-user]').forEach(button => button.addEventListener("click", () => resetUserPassword(button.dataset.resetUser)));
  $$('[data-remove-user]').forEach(button => button.addEventListener("click", () => removeUserAccess(button.dataset.removeUser)));
}

function updateUserPermissionPanel() {
  const adminProfile = $("#user-profile")?.value === ADMIN_PROFILE;
  $("#user-permissions-panel")?.classList.toggle("hidden", adminProfile);
}

function openUserModal(id = "") {
  if (!isAdminUser()) {
    toast("Somente administradores podem gerenciar usuários.", "error");
    return;
  }
  const item = state.users.find(user => user.id === id);
  $("#user-form").reset();
  $("#user-modal-title").textContent = item ? "Editar usuário" : "Novo usuário";
  $("#user-id").value = item?.id || "";
  $("#user-name").value = item?.nome || "";
  $("#user-email").value = item?.email || "";
  $("#user-profile").value = item?.perfil || MANAGER_PROFILE;
  $("#user-active").checked = item?.ativo !== false;
  $("#perm-quotes").checked = item?.permissoes?.cotacoes ?? true;
  $("#perm-stores").checked = item?.permissoes?.lojas ?? true;
  $("#perm-products").checked = item?.permissoes?.produtos ?? true;
  $("#perm-suppliers").checked = item?.permissoes?.fornecedores ?? true;
  $("#user-password").value = "";
  $("#user-password").required = !item;
  $("#user-password-wrap").classList.toggle("hidden", Boolean(item));
  $("#user-email").disabled = Boolean(item);
  $("#user-email-note").classList.toggle("hidden", !item);
  if (item?.id === state.admin?.uid) {
    $("#user-active").checked = true;
    $("#user-active").disabled = true;
    $("#user-profile").value = ADMIN_PROFILE;
    $("#user-profile").disabled = true;
  } else {
    $("#user-active").disabled = false;
    $("#user-profile").disabled = false;
  }
  updateUserPermissionPanel();
  openModal("#user-modal");
}

async function saveUser(event) {
  event.preventDefault();
  if (!isAdminUser()) return;
  const button = event.submitter;
  const id = $("#user-id").value;
  const profile = $("#user-profile").value;
  const permissions = {
    cotacoes: $("#perm-quotes").checked,
    lojas: $("#perm-stores").checked,
    produtos: $("#perm-products").checked,
    fornecedores: $("#perm-suppliers").checked
  };
  const data = {
    nome: $("#user-name").value.trim(),
    perfil: profile,
    ativo: $("#user-active").checked,
    permissoes: profile === ADMIN_PROFILE
      ? { cotacoes: true, lojas: true, produtos: true, fornecedores: true }
      : permissions,
    atualizadoEm: serverTimestamp(),
    atualizadoPor: state.admin.uid
  };
  setButtonLoading(button, true, id ? "Salvando..." : "Criando conta...");
  let secondaryApp = null;
  let createdCredential = null;
  try {
    if (id) {
      const existing = state.users.find(item => item.id === id);
      await setDoc(doc(db, "usuarios", id), { ...data, email: existing?.email || "" }, { merge: true });
      if (id === state.admin.uid) state.adminProfile = { ...state.adminProfile, ...data, email: existing?.email || state.admin.email };
    } else {
      const email = $("#user-email").value.trim().toLowerCase();
      const password = $("#user-password").value;
      if (password.length < 6) {
        toast("A senha inicial deve ter pelo menos 6 caracteres.", "error");
        return;
      }
      secondaryApp = initializeApp(firebaseConfig, `user-admin-${Date.now()}-${Math.random().toString(16).slice(2)}`);
      const secondaryAuth = getAuth(secondaryApp);
      await setPersistence(secondaryAuth, inMemoryPersistence);
      createdCredential = await createUserWithEmailAndPassword(secondaryAuth, email, password);
      try {
        await setDoc(doc(db, "usuarios", createdCredential.user.uid), {
          ...data,
          email,
          criadoEm: serverTimestamp(),
          criadoPor: state.admin.uid
        });
      } catch (firestoreError) {
        await deleteUser(createdCredential.user).catch(() => null);
        throw firestoreError;
      } finally {
        await signOut(secondaryAuth).catch(() => null);
      }
    }
    closeModals();
    toast(id ? "Usuário atualizado." : "Usuário criado e pronto para acessar.", "success");
    await loadAdminData();
  } catch (error) {
    console.error(error);
    const message = ({
      "auth/email-already-in-use": "Este e-mail já possui uma conta no Firebase Authentication.",
      "auth/invalid-email": "Informe um e-mail válido.",
      "auth/weak-password": "A senha inicial é muito fraca. Use pelo menos 6 caracteres.",
      "auth/operation-not-allowed": "Ative o provedor E-mail/Senha no Firebase Authentication."
    })[error?.code] || "Não foi possível salvar o usuário.";
    toast(message, "error");
  } finally {
    if (secondaryApp) await deleteApp(secondaryApp).catch(() => null);
    setButtonLoading(button, false);
  }
}

function resetUserPassword(id) {
  const item = state.users.find(user => user.id === id);
  if (!item?.email) return;
  confirmAction("Redefinir senha", `Enviar um e-mail de redefinição de senha para ${item.email}?`, async () => {
    try {
      await sendPasswordResetEmail(auth, item.email);
      toast("E-mail de redefinição enviado.", "success");
    } catch (error) {
      console.error(error);
      toast("Não foi possível enviar a redefinição de senha.", "error");
    }
  });
}

function removeUserAccess(id) {
  if (id === state.admin?.uid) {
    toast("Você não pode desativar o próprio acesso enquanto está conectado.", "error");
    return;
  }
  const item = state.users.find(user => user.id === id);
  if (!item) return;
  const activate = item.ativo === false;
  confirmAction(
    activate ? "Reativar acesso" : "Desativar acesso",
    activate
      ? `Reativar o acesso de ${item.nome || item.email || "este usuário"}?`
      : `Desativar o acesso de ${item.nome || item.email || "este usuário"}? A conta e o histórico serão preservados.`,
    async () => {
      try {
        await updateDoc(doc(db, "usuarios", id), { ativo: activate, atualizadoEm: serverTimestamp(), atualizadoPor: state.admin.uid });
        toast(activate ? "Usuário reativado." : "Usuário desativado. O histórico foi preservado.", "success");
        await loadAdminData();
      } catch (error) {
        console.error(error);
        toast(activate ? "Não foi possível reativar o usuário." : "Não foi possível desativar o usuário.", "error");
      }
    }
  );
}

function renderDashboard() {
  $("#metric-open-quotes").textContent = state.quotes.filter(item => item.status === "aberta").length;
  $("#metric-analysis-quotes").textContent = state.quotes.filter(item => item.status === "analise").length;
  $("#metric-stores").textContent = state.stores.filter(item => item.ativo !== false).length;
  $("#metric-suppliers").textContent = state.suppliers.filter(item => item.ativo !== false).length;
  $("#metric-products").textContent = state.products.filter(item => item.ativo !== false).length;
  if ($("#metric-users")) $("#metric-users").textContent = state.users.filter(item => item.ativo !== false).length;

  const recent = state.quotes.slice(0, 5);
  $("#dashboard-quotes").innerHTML = recent.length ? recent.map(quote => {
    const invites = state.invites.filter(item => item.cotacaoId === quote.id);
    const answered = invites.filter(isSubmittedInvite).length;
    return `
      <button class="list-row" data-open-quote="${quote.id}">
        <div>
          <strong>${escapeHtml(quote.titulo)}</strong>
          <span>${escapeHtml(quote.loja?.nome || "Loja não informada")} · ${answered} de ${invites.length} respostas · Prazo ${formatDate(quote.prazo, true)}</span>
        </div>
        <span class="status-badge ${quoteStatusClass(quote.status)}">${quoteStatusLabel(quote.status)}</span>
      </button>`;
  }).join("") : `
    <div class="empty-state compact">
      <div class="empty-icon">▤</div>
      <h3>Nenhuma cotação criada</h3>
      <p>As cotações recentes aparecerão aqui.</p>
    </div>`;
  bindOpenQuoteButtons();
}

function renderStores() {
  const search = normalizeText($("#store-search")?.value);
  const filtered = state.stores.filter(item => {
    const haystack = normalizeText(`${item.nome} ${item.documento || ""} ${item.cidade || ""} ${item.codigo || ""}`);
    return !search || haystack.includes(search);
  });

  $("#stores-table").innerHTML = filtered.map(item => `
    <tr>
      <td><div class="table-title"><strong>${escapeHtml(item.nome)}</strong><span>${escapeHtml(item.codigo || "Sem identificação interna")}</span></div></td>
      <td>${escapeHtml(item.documento || "—")}</td>
      <td>${escapeHtml(item.cidade || "—")}</td>
      <td><span class="status-badge ${item.ativo !== false ? "active" : "inactive"}">${item.ativo !== false ? "Ativa" : "Inativa"}</span></td>
      <td><div class="actions-cell"><button class="mini-button" data-edit-store="${item.id}">Editar</button><button class="mini-button danger" data-delete-store="${item.id}">Excluir</button></div></td>
    </tr>`).join("");

  $("#stores-empty").classList.toggle("hidden", filtered.length > 0);
  $$('[data-edit-store]').forEach(button => button.addEventListener("click", () => openStoreModal(button.dataset.editStore)));
  $$('[data-delete-store]').forEach(button => button.addEventListener("click", () => deleteStore(button.dataset.deleteStore)));
}

function openStoreModal(id = "") {
  const item = state.stores.find(store => store.id === id);
  $("#store-modal-title").textContent = item ? "Editar loja" : "Nova loja";
  $("#store-form").reset();
  $("#store-id").value = item?.id || "";
  $("#store-name").value = item?.nome || "";
  $("#store-document").value = item?.documento || "";
  $("#store-city").value = item?.cidade || "";
  $("#store-code").value = item?.codigo || "";
  $("#store-notes").value = item?.observacoes || "";
  $("#store-active").checked = item?.ativo !== false;
  openModal("#store-modal");
}

async function saveStore(event) {
  event.preventDefault();
  const button = event.submitter;
  setButtonLoading(button, true);
  const id = $("#store-id").value || crypto.randomUUID();
  const data = {
    nome: $("#store-name").value.trim(),
    documento: $("#store-document").value.trim(),
    cidade: $("#store-city").value.trim(),
    codigo: $("#store-code").value.trim(),
    observacoes: $("#store-notes").value.trim(),
    ativo: $("#store-active").checked,
    atualizadoEm: serverTimestamp(),
    atualizadoPor: state.admin.uid
  };
  try {
    const existing = state.stores.some(item => item.id === id);
    await setDoc(doc(db, "lojas", id), {
      ...data,
      ...(existing ? {} : { criadoEm: serverTimestamp(), criadoPor: state.admin.uid })
    }, { merge: true });
    closeModals();
    toast("Loja salva com sucesso.", "success");
    await loadAdminData();
  } catch (error) {
    console.error(error);
    toast("Não foi possível salvar a loja.", "error");
  } finally {
    setButtonLoading(button, false);
  }
}

function deleteStore(id) {
  const item = state.stores.find(store => store.id === id);
  const quoteCount = state.quotes.filter(quote => quote.lojaId === id).length;
  const historyWarning = quoteCount
    ? ` Existem ${quoteCount} cotação(ões) vinculada(s), mas o histórico manterá a cópia do nome e dados da loja usada na época.`
    : "";
  confirmAction("Excluir loja", `Deseja excluir permanentemente ${item?.nome || "esta loja"}?${historyWarning}`, async () => {
    try {
      await deleteDoc(doc(db, "lojas", id));
      toast("Loja excluída. O histórico das cotações foi preservado.", "success");
      await loadAdminData();
    } catch (error) {
      console.error(error);
      toast("Não foi possível excluir a loja.", "error");
    }
  });
}

function renderSuppliers() {
  const search = normalizeText($("#supplier-search")?.value);
  const filtered = state.suppliers.filter(item => {
    const haystack = normalizeText(`${item.nome} ${item.nomeFantasia || ""} ${item.documento || ""} ${item.email || ""}`);
    return !search || haystack.includes(search);
  });

  $("#suppliers-table").innerHTML = filtered.map(item => `
    <tr>
      <td><div class="table-title"><strong>${escapeHtml(item.nome)}</strong><span>${escapeHtml(item.nomeFantasia || "Sem nome fantasia")}</span></div></td>
      <td>${escapeHtml(item.documento || "—")}</td>
      <td><div class="table-title"><strong>${escapeHtml(item.responsavel || "—")}</strong><span>${escapeHtml(item.whatsapp || item.email || "Sem contato")}</span></div></td>
      <td><span class="status-badge ${item.ativo !== false ? "active" : "inactive"}">${item.ativo !== false ? "Ativo" : "Inativo"}</span></td>
      <td><div class="actions-cell"><button class="mini-button" data-edit-supplier="${item.id}">Editar</button><button class="mini-button danger" data-delete-supplier="${item.id}">Excluir</button></div></td>
    </tr>`).join("");

  $("#suppliers-empty").classList.toggle("hidden", filtered.length > 0);
  $$('[data-edit-supplier]').forEach(button => button.addEventListener("click", () => openSupplierModal(button.dataset.editSupplier)));
  $$('[data-delete-supplier]').forEach(button => button.addEventListener("click", () => deleteSupplier(button.dataset.deleteSupplier)));
}

function openSupplierModal(id = "") {
  const item = state.suppliers.find(supplier => supplier.id === id);
  $("#supplier-modal-title").textContent = item ? "Editar fornecedor" : "Novo fornecedor";
  $("#supplier-form").reset();
  $("#supplier-id").value = item?.id || "";
  $("#supplier-name").value = item?.nome || "";
  $("#supplier-trade-name").value = item?.nomeFantasia || "";
  $("#supplier-document").value = item?.documento || "";
  $("#supplier-contact-name").value = item?.responsavel || "";
  $("#supplier-email").value = item?.email || "";
  $("#supplier-phone").value = item?.whatsapp || "";
  $("#supplier-notes").value = item?.observacoes || "";
  $("#supplier-active").checked = item?.ativo !== false;
  openModal("#supplier-modal");
}

async function saveSupplier(event) {
  event.preventDefault();
  const button = event.submitter;
  setButtonLoading(button, true);
  const id = $("#supplier-id").value || crypto.randomUUID();
  const data = {
    nome: $("#supplier-name").value.trim(),
    nomeFantasia: $("#supplier-trade-name").value.trim(),
    documento: $("#supplier-document").value.trim(),
    responsavel: $("#supplier-contact-name").value.trim(),
    email: $("#supplier-email").value.trim().toLowerCase(),
    whatsapp: $("#supplier-phone").value.trim(),
    observacoes: $("#supplier-notes").value.trim(),
    ativo: $("#supplier-active").checked,
    atualizadoEm: serverTimestamp(),
    atualizadoPor: state.admin.uid
  };
  try {
    const existing = state.suppliers.some(item => item.id === id);
    await setDoc(doc(db, "fornecedores", id), {
      ...data,
      ...(existing ? {} : { criadoEm: serverTimestamp(), criadoPor: state.admin.uid })
    }, { merge: true });
    closeModals();
    toast("Fornecedor salvo com sucesso.", "success");
    await loadAdminData();
  } catch (error) {
    console.error(error);
    toast("Não foi possível salvar o fornecedor.", "error");
  } finally {
    setButtonLoading(button, false);
  }
}

function deleteSupplier(id) {
  const item = state.suppliers.find(supplier => supplier.id === id);
  const quoteCount = state.quotes.filter(quote => (quote.fornecedorIds || []).includes(id)).length;
  confirmAction("Excluir fornecedor", `Deseja excluir ${item?.nome || "este fornecedor"}?${quoteCount ? ` Ele participa de ${quoteCount} cotação(ões).` : ""} As cotações existentes manterão os dados e propostas já registrados.`, async () => {
    try {
      await deleteDoc(doc(db, "fornecedores", id));
      toast("Fornecedor excluído.", "success");
      await loadAdminData();
    } catch (error) {
      console.error(error);
      toast("Não foi possível excluir o fornecedor.", "error");
    }
  });
}

function renderProducts() {
  const search = normalizeText($("#product-search")?.value);
  const filtered = state.products.filter(item => {
    const haystack = normalizeText(`${item.nome} ${item.categoria || ""} ${item.unidade || ""} ${item.especificacao || ""}`);
    return !search || haystack.includes(search);
  });

  $("#products-table").innerHTML = filtered.map(item => `
    <tr>
      <td><div class="table-title"><strong>${escapeHtml(item.nome)}</strong><span>${escapeHtml(item.codigo || "Sem código interno")}</span></div></td>
      <td>${escapeHtml(item.categoria || "—")}</td>
      <td>${escapeHtml(item.unidade || "—")}</td>
      <td>${escapeHtml(item.especificacao || "—")}</td>
      <td><div class="actions-cell"><button class="mini-button" data-edit-product="${item.id}">Editar</button><button class="mini-button danger" data-delete-product="${item.id}">Excluir</button></div></td>
    </tr>`).join("");

  $("#products-empty").classList.toggle("hidden", filtered.length > 0);
  $$('[data-edit-product]').forEach(button => button.addEventListener("click", () => openProductModal(button.dataset.editProduct)));
  $$('[data-delete-product]').forEach(button => button.addEventListener("click", () => deleteProduct(button.dataset.deleteProduct)));
}

function openProductModal(id = "") {
  const item = state.products.find(product => product.id === id);
  $("#product-modal-title").textContent = item ? "Editar produto" : "Novo produto";
  $("#product-form").reset();
  $("#product-id").value = item?.id || "";
  $("#product-name").value = item?.nome || "";
  $("#product-category").value = item?.categoria || "";
  $("#product-unit").value = item?.unidade || "";
  $("#product-code").value = item?.codigo || "";
  $("#product-specification").value = item?.especificacao || "";
  $("#product-active").checked = item?.ativo !== false;
  openModal("#product-modal");
}

async function saveProduct(event) {
  event.preventDefault();
  const button = event.submitter;
  setButtonLoading(button, true);
  const id = $("#product-id").value || crypto.randomUUID();
  const data = {
    nome: $("#product-name").value.trim(),
    categoria: $("#product-category").value.trim(),
    unidade: $("#product-unit").value.trim(),
    codigo: $("#product-code").value.trim(),
    especificacao: $("#product-specification").value.trim(),
    ativo: $("#product-active").checked,
    atualizadoEm: serverTimestamp(),
    atualizadoPor: state.admin.uid
  };
  try {
    const existing = state.products.some(item => item.id === id);
    await setDoc(doc(db, "produtos", id), {
      ...data,
      ...(existing ? {} : { criadoEm: serverTimestamp(), criadoPor: state.admin.uid })
    }, { merge: true });
    closeModals();
    toast("Produto salvo com sucesso.", "success");
    await loadAdminData();
  } catch (error) {
    console.error(error);
    toast("Não foi possível salvar o produto.", "error");
  } finally {
    setButtonLoading(button, false);
  }
}

function deleteProduct(id) {
  const item = state.products.find(product => product.id === id);
  const quoteCount = state.quotes.filter(quote => (quote.itens || []).some(product => product.produtoId === id)).length;
  confirmAction("Excluir produto", `Deseja excluir ${item?.nome || "este produto"}?${quoteCount ? ` Ele aparece em ${quoteCount} cotação(ões).` : ""} As cotações existentes manterão a especificação registrada.`, async () => {
    try {
      await deleteDoc(doc(db, "produtos", id));
      toast("Produto excluído.", "success");
      await loadAdminData();
    } catch (error) {
      console.error(error);
      toast("Não foi possível excluir o produto.", "error");
    }
  });
}

function renderQuotes() {
  const storeFilter = $("#quote-store-filter");
  if (storeFilter) {
    const selected = storeFilter.value || "all";
    const storeMap = new Map(state.stores.map(store => [store.id, store.nome]));
    state.quotes.forEach(quote => {
      if (quote.lojaId && !storeMap.has(quote.lojaId)) storeMap.set(quote.lojaId, quote.loja?.nome || "Loja removida");
    });
    const options = [...storeMap.entries()].sort((a, b) => String(a[1]).localeCompare(String(b[1])));
    storeFilter.innerHTML = '<option value="all">Todas as lojas</option>' + options.map(([id, name]) => `<option value="${id}">${escapeHtml(name)}</option>`).join("");
    storeFilter.value = storeMap.has(selected) ? selected : "all";
  }
  const search = normalizeText($("#quote-search")?.value || "");
  const selectedStore = $("#quote-store-filter")?.value || "all";
  const filtered = state.quotes.filter(quote => {
    const statusOk = state.quoteFilter === "all" || quote.status === state.quoteFilter;
    const storeOk = selectedStore === "all" || quote.lojaId === selectedStore;
    const haystack = normalizeText(`${quote.codigo || ""} ${quote.titulo || ""} ${quote.descricao || ""} ${quote.loja?.nome || ""}`);
    const searchOk = !search || haystack.includes(search);
    return statusOk && storeOk && searchOk;
  });
  $("#quotes-grid").innerHTML = filtered.map(quote => {
    const invites = state.invites.filter(item => item.cotacaoId === quote.id);
    const answered = invites.filter(isSubmittedInvite).length;
    const percent = invites.length ? Math.round((answered / invites.length) * 100) : 0;
    return `
      <article class="quote-card">
        <div class="quote-card-top">
          <div>
            <span class="quote-code">${escapeHtml(quote.codigo || "COTAÇÃO")}</span>
            <h3>${escapeHtml(quote.titulo)}</h3>
            <p>${escapeHtml(quote.descricao || "Sem descrição adicional.")}</p>
          </div>
          <span class="status-badge ${quoteStatusClass(quote.status)}">${quoteStatusLabel(quote.status)}</span>
        </div>
        <div class="quote-progress">
          <div class="progress-label"><span>Respostas recebidas</span><strong>${answered}/${invites.length}</strong></div>
          <div class="progress-bar"><span style="width:${percent}%"></span></div>
        </div>
        <div class="quote-meta three">
          <div><span>Loja</span><strong>${escapeHtml(quote.loja?.nome || "Não informada")}</strong></div>
          <div><span>Produtos</span><strong>${quote.itens?.length || 0} itens</strong></div>
          <div><span>Prazo</span><strong>${formatDate(quote.prazo, true)}</strong></div>
        </div>
        <div class="quote-card-actions">
          <button class="primary-button" data-open-quote="${quote.id}">Abrir cotação</button>
          <button class="mini-button" data-edit-quote="${quote.id}">Editar</button>
          <button class="mini-button danger" data-delete-quote="${quote.id}">Excluir</button>
        </div>
      </article>`;
  }).join("");
  $("#quotes-empty").classList.toggle("hidden", filtered.length > 0);
  bindOpenQuoteButtons();
}

function bindOpenQuoteButtons() {
  $$('[data-open-quote]').forEach(button => {
    button.onclick = () => openQuoteDetail(button.dataset.openQuote);
  });
  $$('[data-edit-quote]').forEach(button => {
    button.onclick = () => openQuoteModal(button.dataset.editQuote);
  });
  $$('[data-delete-quote]').forEach(button => {
    button.onclick = () => deleteQuote(button.dataset.deleteQuote);
  });
}

function quoteHasStarted(quoteId) {
  return state.invites.some(invite => invite.cotacaoId === quoteId && ["rascunho", "enviada", "bloqueado", "cancelado"].includes(invite.status));
}

function nextQuoteCode() {
  const year = new Date().getFullYear();
  const prefix = `COT-${year}-`;
  const max = state.quotes.reduce((current, quote) => {
    if (!String(quote.codigo || "").startsWith(prefix)) return current;
    const number = Number(String(quote.codigo).slice(prefix.length));
    return Number.isFinite(number) ? Math.max(current, number) : current;
  }, 0);
  return `${prefix}${String(max + 1).padStart(4, "0")}`;
}

function openQuoteModal(id = "") {
  if (!hasPermission("cotacoes")) {
    toast("Seu usuário não possui permissão para gerenciar cotações.", "error");
    return;
  }

  const quote = id ? state.quotes.find(item => item.id === id) : null;
  if (id && !quote) {
    toast("Cotação não encontrada.", "error");
    return;
  }
  const lockedStructure = Boolean(quote && (quoteHasStarted(quote.id) || ["finalizada", "cancelada"].includes(quote.status)));
  const currentStoreId = quote?.lojaId || "";
  const currentProductIds = new Set((quote?.itens || []).map(item => item.produtoId));
  const currentSupplierIds = new Set(quote?.fornecedorIds || state.invites.filter(invite => invite.cotacaoId === quote?.id).map(invite => invite.fornecedorId));

  const availableStores = state.stores.filter(item => item.ativo !== false || item.id === currentStoreId);
  if (quote && currentStoreId && !availableStores.some(item => item.id === currentStoreId)) {
    availableStores.push({ id: currentStoreId, ...(quote.loja || {}), removido: true });
  }
  const availableProducts = state.products.filter(item => item.ativo !== false || currentProductIds.has(item.id));
  if (quote) {
    (quote.itens || []).forEach(snapshot => {
      if (!availableProducts.some(item => item.id === snapshot.produtoId)) {
        availableProducts.push({
          id: snapshot.produtoId,
          nome: snapshot.nome,
          unidade: snapshot.unidade,
          especificacao: snapshot.especificacao,
          codigo: snapshot.codigo || "",
          categoria: snapshot.categoria || "",
          removido: true
        });
      }
    });
  }
  const availableSuppliers = state.suppliers.filter(item => item.ativo !== false || currentSupplierIds.has(item.id));
  if (quote) {
    const quoteInvites = state.invites.filter(invite => invite.cotacaoId === quote.id);
    quoteInvites.forEach(invite => {
      if (!availableSuppliers.some(item => item.id === invite.fornecedorId)) {
        availableSuppliers.push({ id: invite.fornecedorId, ...(invite.fornecedor || {}), removido: true });
      }
    });
  }

  if (!quote && (!availableStores.length || !availableProducts.length || !availableSuppliers.length)) {
    toast("Cadastre pelo menos uma loja, um produto e um fornecedor ativo antes de criar a cotação.", "error");
    return;
  }

  $("#quote-form").reset();
  $("#quote-id").value = quote?.id || "";
  $("#quote-modal-title").textContent = quote ? "Editar cotação" : "Criar cotação";
  $("#quote-submit-button").textContent = quote ? "Salvar alterações" : "Criar e gerar links";
  $("#quote-edit-lock-note").classList.toggle("hidden", !lockedStructure);

  const defaultDeadline = new Date(Date.now() + 3 * 24 * 60 * 60 * 1000);
  defaultDeadline.setHours(17, 0, 0, 0);
  $("#quote-deadline").value = toDateTimeLocal(quote?.prazo ? toDate(quote.prazo) : defaultDeadline);
  $("#quote-title").value = quote?.titulo || "";
  $("#quote-description").value = quote?.descricao || "";

  $("#quote-store").innerHTML = '<option value="">Selecione a loja</option>' + availableStores.map(item => `<option value="${item.id}" ${item.id === currentStoreId ? "selected" : ""}>${escapeHtml(item.nome)}${item.cidade ? ` — ${escapeHtml(item.cidade)}` : ""}${item.removido ? " — removida" : ""}</option>`).join("");
  $("#quote-store").disabled = lockedStructure;

  $("#quote-product-options").innerHTML = availableProducts.map(item => `
    <label class="check-row">
      <input type="checkbox" name="quote-product" value="${item.id}" ${currentProductIds.has(item.id) ? "checked" : ""} ${lockedStructure ? "disabled" : ""}>
      <span><strong>${escapeHtml(item.nome)}${item.removido ? " (removido do catálogo)" : ""}</strong><span>${escapeHtml(item.unidade)} · ${escapeHtml(item.especificacao)}</span></span>
    </label>`).join("");
  $("#quote-supplier-options").innerHTML = availableSuppliers.map(item => `
    <label class="check-row">
      <input type="checkbox" name="quote-supplier" value="${item.id}" ${currentSupplierIds.has(item.id) ? "checked" : ""} ${lockedStructure ? "disabled" : ""}>
      <span><strong>${escapeHtml(item.nome)}${item.removido ? " (removido do cadastro)" : ""}</strong><span>${escapeHtml(item.whatsapp || item.email || "Sem contato")}</span></span>
    </label>`).join("");

  const updateCounts = () => {
    $("#selected-products-count").textContent = `${$$('input[name="quote-product"]:checked').length} selecionados`;
    $("#selected-suppliers-count").textContent = `${$$('input[name="quote-supplier"]:checked').length} selecionados`;
  };
  $$('#quote-modal input[type="checkbox"]').forEach(input => input.addEventListener("change", updateCounts));
  updateCounts();
  openModal("#quote-modal");
}

async function createQuote(event) {
  event.preventDefault();
  if (!hasPermission("cotacoes")) return;
  const button = event.submitter;
  const existingId = $("#quote-id").value;
  if (existingId) {
    await updateExistingQuote(existingId, button);
    return;
  }

  const productIds = $$('input[name="quote-product"]:checked').map(input => input.value);
  const supplierIds = $$('input[name="quote-supplier"]:checked').map(input => input.value);
  const storeId = $("#quote-store").value;
  const store = state.stores.find(item => item.id === storeId);
  if (!store || !productIds.length || !supplierIds.length) {
    toast("Selecione a loja, pelo menos um produto e um fornecedor.", "error");
    return;
  }

  const deadline = new Date($("#quote-deadline").value);
  if (Number.isNaN(deadline.getTime()) || deadline.getTime() <= Date.now()) {
    toast("O prazo precisa estar no futuro.", "error");
    return;
  }

  setButtonLoading(button, true, "Criando...");
  try {
    const quoteId = crypto.randomUUID();
    const code = nextQuoteCode();
    const items = productIds.map(id => {
      const product = state.products.find(item => item.id === id);
      return {
        produtoId: id,
        nome: product.nome,
        categoria: product.categoria || "",
        unidade: product.unidade,
        codigo: product.codigo || "",
        especificacao: product.especificacao
      };
    });
    const title = $("#quote-title").value.trim();
    const description = $("#quote-description").value.trim();
    const deadlineTimestamp = Timestamp.fromDate(deadline);
    const batch = writeBatch(db);

    batch.set(doc(db, "cotacoes", quoteId), {
      codigo: code,
      titulo: title,
      descricao: description,
      prazo: deadlineTimestamp,
      status: "aberta",
      lojaId: store.id,
      loja: {
        nome: store.nome,
        documento: store.documento || "",
        cidade: store.cidade || "",
        codigo: store.codigo || ""
      },
      itens: items,
      fornecedorIds: supplierIds,
      criadoEm: serverTimestamp(),
      atualizadoEm: serverTimestamp(),
      criadoPor: state.admin.uid,
      atualizadoPor: state.admin.uid
    });

    supplierIds.forEach(supplierId => {
      const supplier = state.suppliers.find(item => item.id === supplierId);
      const token = randomToken();
      batch.set(doc(db, "convites", token), buildInviteData({ token, quoteId, code, title, description, store, supplier, items, deadlineTimestamp }));
    });

    await batch.commit();
    closeModals();
    toast("Cotação criada e links gerados.", "success");
    await loadAdminData();
    openQuoteDetail(quoteId);
  } catch (error) {
    console.error(error);
    toast("Não foi possível criar a cotação.", "error");
  } finally {
    setButtonLoading(button, false);
  }
}

function buildInviteData({ token, quoteId, code, title, description, store, supplier, items, deadlineTimestamp }) {
  return {
    token,
    cotacaoId: quoteId,
    cotacaoCodigo: code,
    cotacaoTitulo: title,
    cotacaoDescricao: description,
    lojaId: store.id,
    loja: {
      nome: store.nome,
      documento: store.documento || "",
      cidade: store.cidade || "",
      codigo: store.codigo || ""
    },
    prazo: deadlineTimestamp,
    fornecedorId: supplier.id,
    fornecedor: {
      nome: supplier.nome,
      nomeFantasia: supplier.nomeFantasia || "",
      documento: supplier.documento || "",
      responsavel: supplier.responsavel || "",
      email: supplier.email || "",
      whatsapp: supplier.whatsapp || ""
    },
    itens: items,
    respostas: {},
    condicoesGerais: {},
    status: "pendente",
    criadoEm: serverTimestamp(),
    atualizadoEm: serverTimestamp()
  };
}

async function updateExistingQuote(quoteId, button) {
  const quote = state.quotes.find(item => item.id === quoteId);
  if (!quote) return;
  const quoteInvites = state.invites.filter(invite => invite.cotacaoId === quoteId);
  const lockedStructure = quoteHasStarted(quoteId) || ["finalizada", "cancelada"].includes(quote.status);
  const deadline = new Date($("#quote-deadline").value);
  if (Number.isNaN(deadline.getTime())) {
    toast("Informe um prazo válido.", "error");
    return;
  }

  const title = $("#quote-title").value.trim();
  const description = $("#quote-description").value.trim();
  let storeId = lockedStructure ? quote.lojaId : $("#quote-store").value;
  let productIds = lockedStructure ? (quote.itens || []).map(item => item.produtoId) : $$('input[name="quote-product"]:checked').map(input => input.value);
  let supplierIds = lockedStructure ? (quote.fornecedorIds || quoteInvites.map(invite => invite.fornecedorId)) : $$('input[name="quote-supplier"]:checked').map(input => input.value);
  const store = lockedStructure
    ? { id: quote.lojaId, ...(quote.loja || {}) }
    : (state.stores.find(item => item.id === storeId) || { id: quote.lojaId, ...(quote.loja || {}) });
  if (!storeId || !productIds.length || !supplierIds.length) {
    toast("A cotação precisa ter loja, produtos e fornecedores.", "error");
    return;
  }

  const items = lockedStructure ? (quote.itens || []) : productIds.map(id => {
    const currentSnapshot = quote.itens?.find(item => item.produtoId === id);
    const product = state.products.find(item => item.id === id);
    return product ? {
      produtoId: id,
      nome: product.nome,
      categoria: product.categoria || "",
      unidade: product.unidade,
      codigo: product.codigo || "",
      especificacao: product.especificacao
    } : currentSnapshot;
  }).filter(Boolean);
  const deadlineTimestamp = Timestamp.fromDate(deadline);
  const allAnswered = quoteInvites.length > 0 && quoteInvites.every(isSubmittedInvite);
  const nextStatus = ["finalizada", "cancelada"].includes(quote.status)
    ? quote.status
    : (allAnswered || deadline.getTime() <= Date.now() ? "analise" : "aberta");

  setButtonLoading(button, true, "Salvando...");
  try {
    const batch = writeBatch(db);
    batch.update(doc(db, "cotacoes", quoteId), {
      titulo: title,
      descricao: description,
      prazo: deadlineTimestamp,
      status: nextStatus,
      lojaId: storeId,
      loja: {
        nome: store.nome || quote.loja?.nome || "",
        documento: store.documento || quote.loja?.documento || "",
        cidade: store.cidade || quote.loja?.cidade || "",
        codigo: store.codigo || quote.loja?.codigo || ""
      },
      itens,
      fornecedorIds: supplierIds,
      atualizadoEm: serverTimestamp(),
      atualizadoPor: state.admin.uid
    });

    const existingBySupplier = new Map(quoteInvites.map(invite => [invite.fornecedorId, invite]));
    for (const invite of quoteInvites) {
      if (!supplierIds.includes(invite.fornecedorId) && !lockedStructure) {
        batch.delete(doc(db, "convites", invite.id));
        continue;
      }
      if (supplierIds.includes(invite.fornecedorId)) {
        batch.update(doc(db, "convites", invite.id), {
          cotacaoTitulo: title,
          cotacaoDescricao: description,
          lojaId: storeId,
          loja: {
            nome: store.nome || quote.loja?.nome || "",
            documento: store.documento || quote.loja?.documento || "",
            cidade: store.cidade || quote.loja?.cidade || "",
            codigo: store.codigo || quote.loja?.codigo || ""
          },
          prazo: deadlineTimestamp,
          itens,
          atualizadoEm: serverTimestamp()
        });
      }
    }

    if (!lockedStructure) {
      for (const supplierId of supplierIds) {
        if (existingBySupplier.has(supplierId)) continue;
        const supplier = state.suppliers.find(item => item.id === supplierId);
        if (!supplier) continue;
        const token = randomToken();
        batch.set(doc(db, "convites", token), buildInviteData({
          token,
          quoteId,
          code: quote.codigo,
          title,
          description,
          store,
          supplier,
          items,
          deadlineTimestamp
        }));
      }
    }

    await batch.commit();
    closeModals();
    toast("Cotação atualizada com sucesso.", "success");
    await loadAdminData();
    openQuoteDetail(quoteId);
  } catch (error) {
    console.error(error);
    toast("Não foi possível atualizar a cotação.", "error");
  } finally {
    setButtonLoading(button, false);
  }
}

function deleteQuote(id) {
  if (!id || !hasPermission("cotacoes")) return;
  const quote = state.quotes.find(item => item.id === id);
  if (!quote) return;
  const invites = state.invites.filter(invite => invite.cotacaoId === id);
  confirmAction("Excluir cotação permanentemente", `Excluir ${quote.codigo || "esta cotação"} — ${quote.titulo}? Serão removidos também ${invites.length} link(s) de fornecedor. Esta ação não pode ser desfeita.`, async () => {
    try {
      const batch = writeBatch(db);
      invites.forEach(invite => batch.delete(doc(db, "convites", invite.id)));
      batch.delete(doc(db, "cotacoes", id));
      await batch.commit();
      if (state.currentQuoteId === id) state.currentQuoteId = null;
      toast("Cotação e convites excluídos.", "success");
      await loadAdminData();
      navigateTo("quotes");
    } catch (error) {
      console.error(error);
      toast("Não foi possível excluir a cotação.", "error");
    }
  });
}

function cancelQuote(id) {
  if (!id || !hasPermission("cotacoes")) return;
  const quote = state.quotes.find(item => item.id === id);
  if (!quote) return;
  if (quote.status === "finalizada") {
    toast("Uma cotação finalizada deve ser preservada ou excluída, não cancelada.", "error");
    return;
  }
  if (quote.status === "cancelada") {
    toast("Esta cotação já está cancelada.", "error");
    return;
  }
  const invites = state.invites.filter(invite => invite.cotacaoId === id);
  confirmAction("Cancelar cotação", `Cancelar ${quote.codigo || "esta cotação"}? Os dados serão preservados, mas os fornecedores não poderão mais responder.`, async () => {
    try {
      const batch = writeBatch(db);
      batch.update(doc(db, "cotacoes", id), { status: "cancelada", atualizadoEm: serverTimestamp(), atualizadoPor: state.admin.uid });
      invites.forEach(invite => batch.update(doc(db, "convites", invite.id), { status: "cancelado", atualizadoEm: serverTimestamp() }));
      await batch.commit();
      toast("Cotação cancelada e respostas bloqueadas.", "success");
      await loadAdminData();
      openQuoteDetail(id);
    } catch (error) {
      console.error(error);
      toast("Não foi possível cancelar a cotação.", "error");
    }
  });
}

function openQuoteDetail(id) {
  state.currentQuoteId = id;
  renderQuoteDetail(id);
  navigateTo("quote-detail");
}

function renderQuoteDetail(id) {
  const quote = state.quotes.find(item => item.id === id);
  if (!quote) {
    toast("Cotação não encontrada.", "error");
    navigateTo("quotes");
    return;
  }
  const invites = state.invites.filter(item => item.cotacaoId === id);
  const submittedInvites = invites.filter(isSubmittedInvite);

  $("#detail-status").className = `status-badge ${quoteStatusClass(quote.status)}`;
  $("#detail-status").textContent = quoteStatusLabel(quote.status);
  $("#detail-code").textContent = quote.codigo || "";
  $("#detail-title").textContent = quote.titulo;
  $("#detail-description").textContent = quote.descricao || "Sem descrição adicional.";
  $("#detail-store").textContent = quote.loja?.nome || "Não informada";
  $("#detail-deadline").textContent = formatDate(quote.prazo, true);
  $("#detail-response-count").textContent = `${submittedInvites.length}/${invites.length}`;
  $("#finalize-quote-button").textContent = quote.status === "finalizada" ? "Atualizar resultado" : "Salvar resultado";
  $("#finalize-quote-button").disabled = quote.status === "cancelada";
  $("#cancel-quote-button").classList.toggle("hidden", ["finalizada", "cancelada"].includes(quote.status));
  $("#edit-quote-button").disabled = false;

  renderQuoteInvites(invites, quote);
  renderComparison(quote, submittedInvites);
  recalculateQuoteTotals();
}

function renderQuoteInvites(invites, quote) {
  $("#quote-invites").innerHTML = invites.length ? invites.map(invite => {
    const url = inviteUrl(invite.id);
    return `
      <div class="invite-row">
        <div>
          <strong>${escapeHtml(invite.fornecedor?.nome || "Fornecedor")}</strong>
          <span class="status-badge ${inviteStatusClass(invite.status)}">${invite.status === "cancelado" && invite.enviadoEm ? "Cancelada · respondeu" : (invite.status === "bloqueado" && !invite.enviadoEm ? "Finalizada · sem resposta" : inviteStatusLabel(invite.status))}</span>
        </div>
        <div class="invite-link" title="${escapeHtml(url)}">${escapeHtml(url)}</div>
        <div class="invite-actions">
          <button class="mini-button" data-copy-invite="${invite.id}">Copiar</button>
          <button class="mini-button" data-whatsapp-invite="${invite.id}">WhatsApp</button>
        </div>
      </div>`;
  }).join("") : `<div class="empty-state compact"><p>Nenhum convite encontrado para esta cotação.</p></div>`;

  $$('[data-copy-invite]').forEach(button => button.addEventListener("click", () => copyText(inviteUrl(button.dataset.copyInvite))));
  $$('[data-whatsapp-invite]').forEach(button => button.addEventListener("click", () => {
    const invite = invites.find(item => item.id === button.dataset.whatsappInvite);
    const text = `Olá! Você foi convidado para responder a cotação "${quote.titulo}" para ${quote.loja?.nome || "nossa loja"}. Prazo: ${formatDate(quote.prazo, true)}. Acesse: ${inviteUrl(invite.id)}`;
    window.open(`https://wa.me/?text=${encodeURIComponent(text)}`, "_blank", "noopener,noreferrer");
  }));
}

function offersForItem(itemId, submittedInvites) {
  return submittedInvites.map(invite => {
    const response = invite.respostas?.[itemId] || {};
    const unitPrice = parseMoney(response.valorUnitario);
    const taxMode = response.impostosModo || "inclusos";
    const reportedTaxPercent = Math.max(0, parseMoney(response.impostoPercentual));
    const reportedTaxFixed = Math.max(0, parseMoney(response.impostoFixo));
    const appliedTaxPercent = taxMode === "adicionais" ? reportedTaxPercent : 0;
    const appliedTaxFixed = taxMode === "adicionais" ? reportedTaxFixed : 0;
    const finalUnitCost = calculateRealUnitCost(unitPrice, appliedTaxPercent, appliedTaxFixed);
    return {
      supplierId: invite.fornecedorId,
      supplierName: invite.fornecedor?.nome || "Fornecedor",
      inviteId: invite.id,
      available: response.disponivel !== false,
      unitPrice,
      taxMode,
      reportedTaxPercent,
      reportedTaxFixed,
      taxPercent: appliedTaxPercent,
      taxFixed: appliedTaxFixed,
      taxValue: calculateTax(unitPrice, appliedTaxPercent, appliedTaxFixed),
      finalUnitCost,
      brand: response.marca || "",
      stock: Number(response.estoqueDisponivel || 0),
      minQty: Number(response.quantidadeMinima || 0),
      deliveryDays: Number(response.prazoEntregaDias || 0),
      notes: response.observacoes || ""
    };
  }).filter(offer => offer.available && offer.unitPrice > 0).sort((a, b) => a.finalUnitCost - b.finalUnitCost || a.unitPrice - b.unitPrice);
}

function savedDecisionForItem(quote, itemId) {
  return quote.resultado?.itens?.find(item => item.produtoId === itemId) || null;
}

function renderComparison(quote, submittedInvites) {
  if (!submittedInvites.length) {
    $("#comparison-container").innerHTML = `
      <div class="empty-state compact">
        <div class="empty-icon">⌛</div>
        <h3>Aguardando propostas enviadas</h3>
        <p>As quantidades e a escolha dos fornecedores serão liberadas quando houver valores enviados.</p>
      </div>`;
    $("#supplier-totals").innerHTML = `<div class="empty-state compact"><p>Nenhuma distribuição calculada.</p></div>`;
    $("#detail-grand-total").textContent = formatMoney(0);
    return;
  }

  $("#comparison-container").innerHTML = (quote.itens || []).map(item => {
    const offers = offersForItem(item.produtoId, submittedInvites);
    const saved = savedDecisionForItem(quote, item.produtoId);
    const selectedSupplierId = saved?.fornecedorId || offers[0]?.supplierId || "";
    const quantity = Number(saved?.quantidade || 0);
    const selectedOffer = offers.find(offer => offer.supplierId === selectedSupplierId);
    const bestCost = offers[0]?.finalUnitCost || 0;
    const taxPercent = Number(saved?.impostoPercentual ?? selectedOffer?.taxPercent ?? 0);
    const taxFixed = Number(saved?.impostoFixo ?? selectedOffer?.taxFixed ?? 0);
    const selectedRealCost = calculateRealUnitCost(selectedOffer?.unitPrice || 0, taxPercent, taxFixed);
    const chosenDifferent = selectedOffer && bestCost > 0 && selectedRealCost > bestCost + 0.0001;

    const priceCards = submittedInvites.map(invite => {
      const response = invite.respostas?.[item.produtoId] || {};
      const price = parseMoney(response.valorUnitario);
      const taxMode = response.impostosModo || "inclusos";
      const pct = taxMode === "adicionais" ? Math.max(0, parseMoney(response.impostoPercentual)) : 0;
      const fixed = taxMode === "adicionais" ? Math.max(0, parseMoney(response.impostoFixo)) : 0;
      const realCost = calculateRealUnitCost(price, pct, fixed);
      const available = response.disponivel !== false && price > 0;
      const isBest = available && Math.abs(realCost - bestCost) < 0.0001;
      const taxText = taxMode === "adicionais"
        ? `Impostos: ${pct ? `${pct.toLocaleString("pt-BR")}%` : "0%"}${fixed ? ` + ${formatMoney(fixed)}/un.` : ""}`
        : "Impostos informados como inclusos";
      return `
        <div class="price-option ${isBest ? "best" : ""} ${!available ? "unavailable" : ""}">
          ${isBest ? '<span class="best-label">MENOR CUSTO REAL</span>' : ""}
          <strong>${escapeHtml(invite.fornecedor?.nome || "Fornecedor")}</strong>
          <span class="price">${available ? formatMoney(realCost) : "Indisponível"}</span>
          ${available ? `<span>Preço base: ${formatMoney(price)}</span><span>${escapeHtml(taxText)}</span>` : ""}
          <span>${escapeHtml(response.marca || "Marca não informada")}</span>
          <span>${response.prazoEntregaDias ? `${Number(response.prazoEntregaDias)} dia(s) para entrega` : "Prazo não informado"}</span>
          <span>${response.estoqueDisponivel ? `Estoque informado: ${Number(response.estoqueDisponivel)}` : "Estoque não informado"}</span>
        </div>`;
    }).join("");

    const options = offers.length
      ? offers.map(offer => `<option value="${offer.supplierId}" ${offer.supplierId === selectedSupplierId ? "selected" : ""}>${escapeHtml(offer.supplierName)} — custo real ${formatMoney(offer.finalUnitCost)}</option>`).join("")
      : '<option value="">Nenhuma proposta válida</option>';

    return `
      <article class="comparison-item" data-comparison-item="${item.produtoId}">
        <div class="comparison-header">
          <div><h3>${escapeHtml(item.nome)}</h3><p>${escapeHtml(item.unidade)} · ${escapeHtml(item.especificacao)}</p></div>
          <span class="quote-code">${escapeHtml(item.codigo || "SEM CÓDIGO")}</span>
        </div>
        <div class="comparison-body">
          <div class="price-options">${priceCards}</div>
          <div class="decision-grid tax-decision-grid">
            <label>Quantidade
              <input class="decision-quantity" type="number" min="0" step="1" value="${quantity}" ${offers.length ? "" : "disabled"}>
            </label>
            <label>Fornecedor escolhido
              <select class="decision-supplier" ${offers.length ? "" : "disabled"}>${options}</select>
            </label>
            <label>Imposto adicional (%)
              <input class="decision-tax-percent" type="number" min="0" max="1000" step="0.01" value="${taxPercent}" ${offers.length ? "" : "disabled"}>
            </label>
            <label>Imposto fixo / unidade
              <input class="decision-tax-fixed" type="number" min="0" step="0.01" value="${taxFixed}" ${offers.length ? "" : "disabled"}>
            </label>
            <label>Custo real unitário
              <div class="real-unit-cost-box">${formatMoney(selectedRealCost)}</div>
            </label>
            <label>Total real do item
              <div class="item-total-box">${formatMoney(selectedRealCost * quantity)}</div>
            </label>
            <label class="decision-info-wrap">Informação da proposta
              <input class="decision-info" value="${selectedOffer ? `Base ${formatMoney(selectedOffer.unitPrice)} · tributos da proposta ${formatMoney(selectedOffer.taxValue)}` : "Sem proposta"}" disabled>
            </label>
          </div>
          <label class="justification-wrap ${chosenDifferent || saved?.justificativa ? "" : "hidden"}">Justificativa da escolha
            <textarea class="decision-justification" rows="2" maxlength="500" placeholder="Obrigatória ao escolher uma opção com custo real superior ao menor custo disponível.">${escapeHtml(saved?.justificativa || "")}</textarea>
          </label>
        </div>
      </article>`;
  }).join("");

  $$(".decision-quantity, .decision-tax-percent, .decision-tax-fixed", $("#comparison-container")).forEach(input => {
    input.addEventListener("input", recalculateQuoteTotals);
    input.addEventListener("change", recalculateQuoteTotals);
  });
  $$(".decision-supplier", $("#comparison-container")).forEach(select => {
    select.addEventListener("change", () => {
      const card = select.closest("[data-comparison-item]");
      const offers = offersForItem(card.dataset.comparisonItem, submittedInvites);
      const offer = offers.find(current => current.supplierId === select.value);
      $(".decision-tax-percent", card).value = offer?.taxPercent || 0;
      $(".decision-tax-fixed", card).value = offer?.taxFixed || 0;
      recalculateQuoteTotals();
    });
  });
}

function getCurrentDecisions() {
  const quote = state.quotes.find(item => item.id === state.currentQuoteId);
  const submittedInvites = state.invites.filter(item => item.cotacaoId === state.currentQuoteId && isSubmittedInvite(item));
  if (!quote) return [];

  return $$("[data-comparison-item]").map(card => {
    const productId = card.dataset.comparisonItem;
    const item = quote.itens.find(product => product.produtoId === productId);
    const offers = offersForItem(productId, submittedInvites);
    const supplierId = $(".decision-supplier", card)?.value || "";
    const offer = offers.find(current => current.supplierId === supplierId);
    const quantity = Math.max(0, Number($(".decision-quantity", card)?.value || 0));
    const taxPercent = Math.max(0, Number($(".decision-tax-percent", card)?.value || 0));
    const taxFixed = Math.max(0, Number($(".decision-tax-fixed", card)?.value || 0));
    const unitPrice = offer?.unitPrice || 0;
    const taxUnitValue = calculateTax(unitPrice, taxPercent, taxFixed);
    const realUnitCost = unitPrice + taxUnitValue;
    const bestOffer = offers[0];
    return {
      produtoId: productId,
      produtoNome: item?.nome || "Produto",
      unidade: item?.unidade || "",
      fornecedorId: supplierId,
      fornecedorNome: offer?.supplierName || "",
      quantidade: quantity,
      valorUnitario: unitPrice,
      impostoPercentual: taxPercent,
      impostoFixo: taxFixed,
      impostoUnitario: taxUnitValue,
      custoUnitarioReal: realUnitCost,
      totalSemImpostos: quantity * unitPrice,
      totalImpostos: quantity * taxUnitValue,
      total: quantity * realUnitCost,
      menorCustoReal: bestOffer?.finalUnitCost || 0,
      quantidadeMinima: offer?.minQty || 0,
      estoqueDisponivel: offer?.stock || 0,
      justificativa: $(".decision-justification", card)?.value.trim() || "",
      escolhaForaMenorPreco: Boolean(offer && bestOffer && realUnitCost > bestOffer.finalUnitCost + 0.0001)
    };
  });
}

function recalculateQuoteTotals() {
  const quote = state.quotes.find(item => item.id === state.currentQuoteId);
  const submittedInvites = state.invites.filter(item => item.cotacaoId === state.currentQuoteId && isSubmittedInvite(item));
  if (!quote || !submittedInvites.length) return;

  $$("[data-comparison-item]").forEach(card => {
    const itemId = card.dataset.comparisonItem;
    const offers = offersForItem(itemId, submittedInvites);
    const supplierId = $(".decision-supplier", card)?.value;
    const offer = offers.find(current => current.supplierId === supplierId);
    const quantity = Math.max(0, Number($(".decision-quantity", card)?.value || 0));
    const taxPercent = Math.max(0, Number($(".decision-tax-percent", card)?.value || 0));
    const taxFixed = Math.max(0, Number($(".decision-tax-fixed", card)?.value || 0));
    const realUnitCost = calculateRealUnitCost(offer?.unitPrice || 0, taxPercent, taxFixed);
    $(".real-unit-cost-box", card).textContent = formatMoney(realUnitCost);
    $(".item-total-box", card).textContent = formatMoney(quantity * realUnitCost);
    $(".decision-info", card).value = offer ? `Base ${formatMoney(offer.unitPrice)} · imposto/un. ${formatMoney(calculateTax(offer.unitPrice, taxPercent, taxFixed))}` : "Sem proposta";
    const bestOffer = offers[0];
    const needsJustification = Boolean(offer && bestOffer && realUnitCost > bestOffer.finalUnitCost + 0.0001);
    $(".justification-wrap", card)?.classList.toggle("hidden", !needsJustification && !$(".decision-justification", card)?.value.trim());
  });

  const decisions = getCurrentDecisions().filter(item => item.quantidade > 0 && item.fornecedorId);
  const grouped = new Map();
  decisions.forEach(item => {
    if (!grouped.has(item.fornecedorId)) grouped.set(item.fornecedorId, { name: item.fornecedorNome, items: [], subtotal: 0, taxes: 0, total: 0 });
    const group = grouped.get(item.fornecedorId);
    group.items.push(item);
    group.subtotal += item.totalSemImpostos;
    group.taxes += item.totalImpostos;
    group.total += item.total;
  });

  $("#supplier-totals").innerHTML = grouped.size ? [...grouped.values()].map(group => `
    <article class="supplier-total-card">
      <h3>${escapeHtml(group.name)}</h3>
      <ul>${group.items.map(item => `<li>${item.quantidade} ${escapeHtml(item.unidade)} — ${escapeHtml(item.produtoNome)} (${formatMoney(item.total)})</li>`).join("")}</ul>
      <div class="cost-breakdown"><span>Produtos <strong>${formatMoney(group.subtotal)}</strong></span><span>Impostos adicionais <strong>${formatMoney(group.taxes)}</strong></span></div>
      <strong class="supplier-grand-total">${formatMoney(group.total)}</strong>
    </article>`).join("") : `<div class="empty-state compact"><p>Informe as quantidades para calcular a distribuição.</p></div>`;

  const grandTotal = decisions.reduce((sum, item) => sum + item.total, 0);
  $("#detail-grand-total").textContent = formatMoney(grandTotal);
}

async function saveQuoteResult() {
  const quote = state.quotes.find(item => item.id === state.currentQuoteId);
  if (!quote) return;
  if (!hasPermission("cotacoes")) {
    toast("Seu usuário não possui permissão para finalizar cotações.", "error");
    return;
  }
  if (quote.status === "cancelada") {
    toast("Uma cotação cancelada não pode receber resultado.", "error");
    return;
  }
  const decisions = getCurrentDecisions();
  const purchased = decisions.filter(item => item.quantidade > 0);
  if (!purchased.length) {
    toast("Informe pelo menos uma quantidade maior que zero.", "error");
    return;
  }
  const invalid = purchased.find(item => !item.fornecedorId || !item.valorUnitario);
  if (invalid) {
    toast(`Selecione uma proposta válida para ${invalid.produtoNome}.`, "error");
    return;
  }
  const missingJustification = purchased.find(item => item.escolhaForaMenorPreco && !item.justificativa);
  if (missingJustification) {
    toast(`Justifique a escolha do fornecedor para ${missingJustification.produtoNome}.`, "error");
    return;
  }
  const belowMinimum = purchased.find(item => item.quantidadeMinima > 0 && item.quantidade < item.quantidadeMinima);
  if (belowMinimum) {
    toast(`${belowMinimum.produtoNome}: a quantidade mínima informada pelo fornecedor é ${belowMinimum.quantidadeMinima}.`, "error");
    return;
  }
  const aboveStock = purchased.find(item => item.estoqueDisponivel > 0 && item.quantidade > item.estoqueDisponivel);
  if (aboveStock) {
    toast(`${aboveStock.produtoNome}: a quantidade ultrapassa o estoque informado (${aboveStock.estoqueDisponivel}).`, "error");
    return;
  }

  const button = $("#finalize-quote-button");
  setButtonLoading(button, true, "Salvando...");
  try {
    const totalSemImpostos = purchased.reduce((sum, item) => sum + item.totalSemImpostos, 0);
    const totalImpostos = purchased.reduce((sum, item) => sum + item.totalImpostos, 0);
    const totalGeral = purchased.reduce((sum, item) => sum + item.total, 0);
    const batch = writeBatch(db);
    batch.update(doc(db, "cotacoes", quote.id), {
      status: "finalizada",
      resultado: {
        itens: decisions,
        totalSemImpostos,
        totalImpostos,
        totalGeral,
        salvoPor: state.admin.uid,
        salvoEm: Timestamp.fromDate(new Date())
      },
      atualizadoEm: serverTimestamp()
    });
    state.invites
      .filter(invite => invite.cotacaoId === quote.id)
      .forEach(invite => batch.update(doc(db, "convites", invite.id), {
        status: "bloqueado",
        atualizadoEm: serverTimestamp()
      }));
    await batch.commit();
    toast("Resultado salvo e cotação finalizada.", "success");
    await loadAdminData();
  } catch (error) {
    console.error(error);
    toast("Não foi possível salvar o resultado.", "error");
  } finally {
    setButtonLoading(button, false);
  }
}

async function initSupplierPortal(token) {
  showOnlyScreen("supplier");
  try {
    const snapshot = await getDoc(doc(db, "convites", token));
    if (!snapshot.exists()) {
      $("#supplier-invalid").classList.remove("hidden");
      return;
    }

    const invite = { id: snapshot.id, ...snapshot.data() };
    renderSupplierPortal(invite);
    bindSupplierForm(invite);
  } catch (error) {
    console.error(error);
    $("#supplier-invalid").classList.remove("hidden");
    toast("Não foi possível abrir o convite. Confira as regras do Firestore.", "error");
  }
}

function renderSupplierPortal(invite) {
  const deadline = toDate(invite.prazo);
  const expired = deadline?.getTime() < Date.now();
  const cancelled = invite.status === "cancelado";
  const locked = invite.status === "bloqueado" || cancelled;
  $("#supplier-content").classList.remove("hidden");
  $("#supplier-quote-title").textContent = invite.cotacaoTitulo || "Cotação";
  $("#supplier-quote-description").textContent = invite.cotacaoDescricao || "Preencha os valores dos itens solicitados.";
  $("#supplier-store-line").textContent = invite.loja?.nome ? `Cotação para: ${invite.loja.nome}${invite.loja.cidade ? ` · ${invite.loja.cidade}` : ""}` : "";
  $("#supplier-company-name").textContent = invite.fornecedor?.nome || "Fornecedor";
  $("#supplier-company-doc").textContent = invite.fornecedor?.documento || "Documento não informado";
  $("#supplier-deadline-badge").textContent = cancelled ? "Cotação cancelada" : (locked ? "Cotação finalizada" : (expired ? "Prazo encerrado" : `Prazo: ${formatDate(invite.prazo, true)}`));
  $("#supplier-deadline-badge").className = `status-badge ${cancelled ? "inactive" : (locked ? "finished" : (expired ? "expired" : "neutral"))}`;

  const responses = invite.respostas || {};
  $("#supplier-items").innerHTML = (invite.itens || []).map((item, index) => {
    const response = responses[item.produtoId] || {};
    const unavailable = response.disponivel === false;
    return `
      <article class="supplier-item" data-supplier-item="${item.produtoId}">
        <div class="supplier-item-header">
          <div>
            <span class="eyebrow">Item ${index + 1}</span>
            <h3>${escapeHtml(item.nome)}</h3>
            <p>${escapeHtml(item.especificacao)}</p>
          </div>
          <span class="unit-tag">Por ${escapeHtml(item.unidade)}</span>
        </div>
        <div class="item-response-grid">
          <label>Valor unitário (R$)
            <input class="supplier-unit-price" type="number" min="0" step="0.01" value="${response.valorUnitario ?? ""}" placeholder="0,00" ${unavailable || expired || locked ? "disabled" : ""}>
          </label>
          <label>Impostos sobre o valor
            <select class="supplier-tax-mode" ${unavailable || expired || locked ? "disabled" : ""}>
              <option value="inclusos" ${(response.impostosModo || "inclusos") === "inclusos" ? "selected" : ""}>Já inclusos no preço</option>
              <option value="adicionais" ${response.impostosModo === "adicionais" ? "selected" : ""}>Adicionar ao preço</option>
            </select>
          </label>
          <label>Imposto adicional (%)
            <input class="supplier-tax-percent" type="number" min="0" max="1000" step="0.01" value="${response.impostoPercentual ?? ""}" placeholder="Ex.: 12" ${unavailable || expired || locked || response.impostosModo !== "adicionais" ? "disabled" : ""}>
          </label>
          <label>Imposto fixo por unidade (R$)
            <input class="supplier-tax-fixed" type="number" min="0" step="0.01" value="${response.impostoFixo ?? ""}" placeholder="Ex.: 2,50" ${unavailable || expired || locked || response.impostosModo !== "adicionais" ? "disabled" : ""}>
          </label>
          <label>Marca oferecida
            <input class="supplier-brand" maxlength="120" value="${escapeHtml(response.marca || "")}" placeholder="Marca/modelo" ${unavailable || expired || locked ? "disabled" : ""}>
          </label>
          <label>Estoque disponível
            <input class="supplier-stock" type="number" min="0" step="1" value="${response.estoqueDisponivel ?? ""}" placeholder="Opcional" ${unavailable || expired || locked ? "disabled" : ""}>
          </label>
          <label>Quantidade mínima
            <input class="supplier-minimum" type="number" min="0" step="1" value="${response.quantidadeMinima ?? ""}" placeholder="Opcional" ${unavailable || expired || locked ? "disabled" : ""}>
          </label>
          <label>Prazo de entrega (dias)
            <input class="supplier-delivery" type="number" min="0" step="1" value="${response.prazoEntregaDias ?? ""}" placeholder="Ex.: 3" ${unavailable || expired || locked ? "disabled" : ""}>
          </label>
          <label>Observações do item
            <input class="supplier-item-notes" maxlength="300" value="${escapeHtml(response.observacoes || "")}" placeholder="Condições ou detalhes" ${unavailable || expired || locked ? "disabled" : ""}>
          </label>
        </div>
        <label class="availability-check">
          <input class="supplier-unavailable" type="checkbox" ${unavailable ? "checked" : ""} ${expired || locked ? "disabled" : ""}>
          <span>Produto indisponível</span>
        </label>
      </article>`;
  }).join("");

  $("#proposal-validity").value = invite.condicoesGerais?.validadeDias ?? "";
  $("#proposal-payment").value = invite.condicoesGerais?.pagamento || "";
  $("#proposal-freight").value = invite.condicoesGerais?.frete || "nao_informado";
  $("#proposal-notes").value = invite.condicoesGerais?.observacoes || "";

  const disabled = expired || locked;
  $$("#supplier-response-form input, #supplier-response-form textarea, #supplier-response-form select, #supplier-response-form button").forEach(element => {
    if (disabled) element.disabled = true;
  });
  if (invite.status === "enviada" && !expired && !locked) {
    $("#submit-proposal-button").textContent = "Atualizar proposta";
  }

  $$(".supplier-tax-mode").forEach(select => select.addEventListener("change", () => {
    const card = select.closest("[data-supplier-item]");
    const additional = select.value === "adicionais";
    $(".supplier-tax-percent", card).disabled = !additional || $(".supplier-unavailable", card).checked;
    $(".supplier-tax-fixed", card).disabled = !additional || $(".supplier-unavailable", card).checked;
    if (!additional) {
      $(".supplier-tax-percent", card).value = "";
      $(".supplier-tax-fixed", card).value = "";
    }
  }));

  $$(".supplier-unavailable").forEach(checkbox => checkbox.addEventListener("change", () => {
    const card = checkbox.closest("[data-supplier-item]");
    $$('input:not(.supplier-unavailable), select', card).forEach(element => {
      element.disabled = checkbox.checked;
      if (checkbox.checked && element.classList.contains("supplier-unit-price")) element.value = "";
    });
    if (!checkbox.checked) {
      const taxMode = $(".supplier-tax-mode", card);
      $(".supplier-tax-percent", card).disabled = taxMode.value !== "adicionais";
      $(".supplier-tax-fixed", card).disabled = taxMode.value !== "adicionais";
    }
  }));
}

function bindSupplierForm(invite) {
  $("#save-draft-button").addEventListener("click", () => saveSupplierResponse(invite, "rascunho", $("#save-draft-button")));
  $("#supplier-response-form").addEventListener("submit", event => {
    event.preventDefault();
    saveSupplierResponse(invite, "enviada", event.submitter);
  });
}

function collectSupplierResponses() {
  const responses = {};
  $$("[data-supplier-item]").forEach(card => {
    const productId = card.dataset.supplierItem;
    const unavailable = $(".supplier-unavailable", card).checked;
    responses[productId] = {
      disponivel: !unavailable,
      valorUnitario: unavailable ? 0 : parseMoney($(".supplier-unit-price", card).value),
      impostosModo: unavailable ? "inclusos" : $(".supplier-tax-mode", card).value,
      impostoPercentual: unavailable || $(".supplier-tax-mode", card).value !== "adicionais" ? 0 : Math.max(0, parseMoney($(".supplier-tax-percent", card).value)),
      impostoFixo: unavailable || $(".supplier-tax-mode", card).value !== "adicionais" ? 0 : Math.max(0, parseMoney($(".supplier-tax-fixed", card).value)),
      marca: unavailable ? "" : $(".supplier-brand", card).value.trim(),
      estoqueDisponivel: unavailable ? 0 : Number($(".supplier-stock", card).value || 0),
      quantidadeMinima: unavailable ? 0 : Number($(".supplier-minimum", card).value || 0),
      prazoEntregaDias: unavailable ? 0 : Number($(".supplier-delivery", card).value || 0),
      observacoes: unavailable ? "Produto indisponível" : $(".supplier-item-notes", card).value.trim()
    };
  });
  return responses;
}

async function saveSupplierResponse(invite, status, button) {
  const deadline = toDate(invite.prazo);
  if (invite.status === "cancelado") {
    toast("Esta cotação foi cancelada pelo gestor.", "error");
    return;
  }
  if (invite.status === "bloqueado") {
    toast("Esta cotação já foi finalizada pelo gestor.", "error");
    return;
  }
  if (deadline?.getTime() < Date.now()) {
    toast("O prazo desta cotação foi encerrado.", "error");
    return;
  }

  const responses = collectSupplierResponses();
  if (status === "enviada") {
    const missing = (invite.itens || []).find(item => {
      const response = responses[item.produtoId];
      return response.disponivel && response.valorUnitario <= 0;
    });
    if (missing) {
      toast(`Informe o valor de ${missing.nome} ou marque o item como indisponível.`, "error");
      return;
    }
  }

  setButtonLoading(button, true, status === "enviada" ? "Enviando..." : "Salvando...");
  try {
    await updateDoc(doc(db, "convites", invite.id), {
      respostas: responses,
      condicoesGerais: {
        validadeDias: Number($("#proposal-validity").value || 0),
        pagamento: $("#proposal-payment").value.trim(),
        frete: $("#proposal-freight").value,
        observacoes: $("#proposal-notes").value.trim()
      },
      status,
      atualizadoEm: serverTimestamp(),
      ...(status === "enviada" ? { enviadoEm: serverTimestamp() } : {})
    });
    invite.respostas = responses;
    invite.status = status;
    toast(status === "enviada" ? "Proposta enviada com sucesso." : "Rascunho salvo.", "success");
    if (status === "enviada") $("#submit-proposal-button").textContent = "Atualizar proposta";
  } catch (error) {
    console.error(error);
    toast("Não foi possível salvar a proposta. Confira sua conexão e tente novamente.", "error");
  } finally {
    setButtonLoading(button, false);
  }
}
