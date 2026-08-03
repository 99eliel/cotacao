import { auth, db } from "./firebase-config.js";
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/12.11.0/firebase-auth.js";
import {
  collection,
  doc,
  getDocs,
  serverTimestamp,
  setDoc
} from "https://www.gstatic.com/firebasejs/12.11.0/firebase-firestore.js";

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const isSupplierPortal = new URLSearchParams(window.location.search).has("convite");

const catalog = {
  stores: [],
  products: new Map(),
  user: null,
  loading: null
};

function ensureProductStoreUi() {
  const productActions = $("#page-products .page-actions");
  const newProductButton = $("#new-product-button");
  if (productActions && newProductButton && !$("#product-store-filter")) {
    const filter = document.createElement("select");
    filter.id = "product-store-filter";
    filter.className = "compact-select";
    filter.setAttribute("aria-label", "Filtrar produtos por loja");
    filter.innerHTML = '<option value="all">Todas as lojas</option>';
    productActions.insertBefore(filter, newProductButton);
  }

  const productHeader = $("#page-products thead tr");
  if (productHeader && !productHeader.querySelector('[data-store-header]')) {
    const header = document.createElement("th");
    header.textContent = "Loja";
    header.dataset.storeHeader = "true";
    productHeader.insertBefore(header, productHeader.children[1] || null);
  }

  const productGrid = $("#product-form .form-grid");
  const productName = $("#product-name")?.closest("label");
  if (productGrid && productName && !$("#product-store")) {
    const label = document.createElement("label");
    label.innerHTML = 'Loja do produto<select id="product-store" required><option value="">Selecione a loja</option></select>';
    productGrid.insertBefore(label, productName);
  }

  const quoteProducts = $("#quote-product-options");
  if (quoteProducts && !$("#quote-product-store-note")) {
    const note = document.createElement("div");
    note.id = "quote-product-store-note";
    note.className = "field-note";
    note.textContent = "Selecione a loja compradora para ver os produtos vinculados.";
    quoteProducts.parentElement?.insertBefore(note, quoteProducts);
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

function notify(message, type = "default") {
  const container = $("#toast-container");
  if (!container) return;
  const element = document.createElement("div");
  element.className = `toast ${type}`;
  element.textContent = message;
  container.appendChild(element);
  window.setTimeout(() => element.remove(), 3800);
}

async function loadCatalogData(force = false) {
  if (catalog.loading && !force) return catalog.loading;
  catalog.loading = Promise.all([
    getDocs(collection(db, "lojas")),
    getDocs(collection(db, "produtos"))
  ]).then(([storesSnapshot, productsSnapshot]) => {
    catalog.stores = storesSnapshot.docs
      .map(item => ({ id: item.id, ...item.data() }))
      .sort((a, b) => String(a.nome || "").localeCompare(String(b.nome || "")));
    catalog.products = new Map(productsSnapshot.docs.map(item => [item.id, { id: item.id, ...item.data() }]));
    return catalog;
  }).catch(error => {
    console.error("Falha ao carregar lojas para os produtos:", error);
    return catalog;
  }).finally(() => {
    catalog.loading = null;
  });
  return catalog.loading;
}

function productStoreName(product) {
  if (product?.loja?.nome) return product.loja.nome;
  return catalog.stores.find(store => store.id === product?.lojaId)?.nome || "Sem loja definida";
}

function storeOptions(currentStoreId = "") {
  const stores = catalog.stores.filter(store => store.ativo !== false || store.id === currentStoreId);
  const product = [...catalog.products.values()].find(item => item.lojaId === currentStoreId);
  if (currentStoreId && !stores.some(store => store.id === currentStoreId) && product?.loja?.nome) {
    stores.push({ id: currentStoreId, ...product.loja, removido: true });
  }
  return stores;
}

async function prepareProductModal() {
  await loadCatalogData(true);
  fillProductStoreFilter();
  const select = $("#product-store");
  if (!select) return;
  const productId = $("#product-id")?.value || "";
  const product = catalog.products.get(productId);
  const currentStoreId = product?.lojaId || "";
  const stores = storeOptions(currentStoreId);

  select.innerHTML = '<option value="">Selecione a loja</option>' + stores.map(store => `
    <option value="${escapeHtml(store.id)}">${escapeHtml(store.nome || "Loja removida")}${store.cidade ? ` — ${escapeHtml(store.cidade)}` : ""}${store.removido ? " — removida" : ""}</option>
  `).join("");
  select.value = currentStoreId;

  const submitButton = $('#product-form button[type="submit"]');
  if (!stores.length) {
    select.disabled = true;
    if (submitButton) submitButton.disabled = true;
    notify("Cadastre pelo menos uma loja ativa antes de cadastrar produtos.", "error");
  } else {
    select.disabled = false;
    if (submitButton) submitButton.disabled = false;
  }
}

async function saveProductWithStore(event) {
  const form = event.currentTarget;
  event.preventDefault();
  event.stopImmediatePropagation();

  const submitButton = event.submitter || $('button[type="submit"]', form);
  const storeId = $("#product-store")?.value || "";
  await loadCatalogData(true);
  const store = catalog.stores.find(item => item.id === storeId);
  if (!store) {
    notify("Selecione uma loja válida para o produto.", "error");
    return;
  }

  const productId = $("#product-id")?.value || crypto.randomUUID();
  const existing = catalog.products.has(productId);
  if ($("#product-id")) $("#product-id").value = productId;

  if (submitButton) {
    submitButton.dataset.originalText = submitButton.textContent;
    submitButton.textContent = "Salvando...";
    submitButton.disabled = true;
  }

  try {
    await setDoc(doc(db, "produtos", productId), {
      lojaId: store.id,
      loja: {
        nome: store.nome || "",
        documento: store.documento || "",
        cidade: store.cidade || "",
        codigo: store.codigo || ""
      },
      nome: $("#product-name")?.value.trim() || "",
      categoria: $("#product-category")?.value.trim() || "",
      unidade: $("#product-unit")?.value.trim() || "",
      codigo: $("#product-code")?.value.trim() || "",
      especificacao: $("#product-specification")?.value.trim() || "",
      ativo: $("#product-active")?.checked !== false,
      atualizadoEm: serverTimestamp(),
      atualizadoPor: catalog.user?.uid || "",
      ...(existing ? {} : {
        criadoEm: serverTimestamp(),
        criadoPor: catalog.user?.uid || ""
      })
    }, { merge: true });

    notify("Produto salvo e vinculado à loja com sucesso.", "success");
    window.setTimeout(() => window.location.reload(), 450);
  } catch (error) {
    console.error(error);
    notify("Não foi possível salvar o produto.", "error");
    if (submitButton) {
      submitButton.textContent = submitButton.dataset.originalText || "Salvar produto";
      submitButton.disabled = false;
    }
  }
}

function fillProductStoreFilter() {
  const filter = $("#product-store-filter");
  if (!filter) return;
  const selected = filter.value || "all";
  const storeMap = new Map(catalog.stores.map(store => [store.id, store.nome || "Loja"]));
  catalog.products.forEach(product => {
    if (product.lojaId && !storeMap.has(product.lojaId)) {
      storeMap.set(product.lojaId, product.loja?.nome || "Loja removida");
    }
  });
  filter.innerHTML = '<option value="all">Todas as lojas</option><option value="unassigned">Sem loja definida</option>'
    + [...storeMap.entries()]
      .sort((a, b) => String(a[1]).localeCompare(String(b[1])))
      .map(([id, name]) => `<option value="${escapeHtml(id)}">${escapeHtml(name)}</option>`)
      .join("");
  filter.value = selected === "unassigned" || storeMap.has(selected) ? selected : "all";
}

function enhanceProductTable() {
  const tbody = $("#products-table");
  if (!tbody) return;

  $$('tr', tbody).forEach(row => {
    if (row.dataset.storeEnhanced === "true") return;
    const editButton = $('[data-edit-product]', row);
    const product = catalog.products.get(editButton?.dataset.editProduct || "");
    if (!product || row.children.length < 2) return;

    const storeExists = product.lojaId && catalog.stores.some(store => store.id === product.lojaId);
    const detail = !product.lojaId ? "Edite para vincular" : (storeExists ? "Loja vinculada" : "Loja removida");
    const cell = document.createElement("td");
    cell.dataset.productStoreCell = "true";
    cell.innerHTML = `<div class="table-title"><strong>${escapeHtml(productStoreName(product))}</strong><span>${escapeHtml(detail)}</span></div>`;
    row.insertBefore(cell, row.children[1]);
    row.dataset.storeEnhanced = "true";
    row.dataset.productStore = product.lojaId || "unassigned";
  });

  applyProductStoreFilter();
}

function applyProductStoreFilter() {
  const filter = $("#product-store-filter");
  const tbody = $("#products-table");
  if (!filter || !tbody) return;
  const selected = filter.value || "all";
  let visible = 0;
  $$('tr', tbody).forEach(row => {
    const show = selected === "all" || row.dataset.productStore === selected;
    row.classList.toggle("hidden", !show);
    if (show) visible += 1;
  });
  $("#products-empty")?.classList.toggle("hidden", visible > 0);
}

function updateSelectedProductCount() {
  const counter = $("#selected-products-count");
  if (counter) counter.textContent = `${$$('input[name="quote-product"]:checked').length} selecionados`;
}

async function prepareQuoteProductFilter() {
  await loadCatalogData(true);
  const storeSelect = $("#quote-store");
  const options = $("#quote-product-options");
  if (!storeSelect || !options) return;
  options.dataset.initialStore = storeSelect.value || "";
  applyQuoteProductFilter();
}

function applyQuoteProductFilter() {
  const storeSelect = $("#quote-store");
  const options = $("#quote-product-options");
  const note = $("#quote-product-store-note");
  if (!storeSelect || !options) return;

  const selectedStoreId = storeSelect.value || "";
  const initialStoreId = options.dataset.initialStore || "";
  let visible = 0;

  $$('.check-row', options).forEach(row => {
    const input = $('input[name="quote-product"]', row);
    if (!input) return;
    const product = catalog.products.get(input.value);
    const belongsToStore = product?.lojaId === selectedStoreId;
    const preserveLocked = input.disabled && input.checked;
    const preserveCurrent = input.checked && selectedStoreId === initialStoreId;
    const show = Boolean(selectedStoreId) && (belongsToStore || preserveLocked || preserveCurrent);
    row.classList.toggle("hidden", !show);
    if (!show && !input.disabled) input.checked = false;
    if (show) visible += 1;
  });

  const store = catalog.stores.find(item => item.id === selectedStoreId);
  if (note) {
    note.textContent = !selectedStoreId
      ? "Selecione a loja compradora para ver os produtos vinculados."
      : (visible
          ? `${visible} produto(s) disponível(is) para ${store?.nome || "a loja selecionada"}.`
          : `Nenhum produto cadastrado para ${store?.nome || "a loja selecionada"}.`);
  }
  updateSelectedProductCount();
}

function validateQuoteProducts(event) {
  const storeId = $("#quote-store")?.value || "";
  const selectedProducts = $$('input[name="quote-product"]:checked');
  const invalid = selectedProducts.some(input => {
    const product = catalog.products.get(input.value);
    return !input.disabled && product && product.lojaId !== storeId;
  });
  if (!invalid) return;
  event.preventDefault();
  event.stopImmediatePropagation();
  notify("A cotação contém produto vinculado a outra loja. Revise a seleção.", "error");
}

function bindEvents() {
  $("#product-form")?.addEventListener("submit", saveProductWithStore, true);
  $("#quote-form")?.addEventListener("submit", validateQuoteProducts, true);
  $("#product-store-filter")?.addEventListener("change", applyProductStoreFilter);
  $("#quote-store")?.addEventListener("change", applyQuoteProductFilter);

  document.addEventListener("click", event => {
    const productTrigger = event.target.closest('#new-product-button, [data-edit-product]');
    if (productTrigger) window.setTimeout(prepareProductModal, 0);

    const quoteTrigger = event.target.closest('#dashboard-new-quote, #new-quote-button, [data-edit-quote], #edit-quote-button');
    if (quoteTrigger) window.setTimeout(prepareQuoteProductFilter, 0);
  });

  const tableObserver = new MutationObserver(() => enhanceProductTable());
  if ($("#products-table")) tableObserver.observe($("#products-table"), { childList: true });

  const quoteObserver = new MutationObserver(() => {
    const options = $("#quote-product-options");
    if (options && options.children.length) prepareQuoteProductFilter();
  });
  if ($("#quote-product-options")) quoteObserver.observe($("#quote-product-options"), { childList: true });
}

if (!isSupplierPortal) {
  ensureProductStoreUi();
  bindEvents();
  onAuthStateChanged(auth, async user => {
    catalog.user = user;
    if (!user) return;
    await loadCatalogData(true);
    fillProductStoreFilter();
    enhanceProductTable();
  });
}
