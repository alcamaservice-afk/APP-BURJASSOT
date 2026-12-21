/**
 * CASA BURJASSOT - Progressive Web App (Versione 6.1: sincronizzazione anti-duplicati + fonti allineate)
 * - Il Google Sheet è la fonte autoritativa all'apertura quando non ci sono modifiche locali in sospeso (!dirty)
 * - Traccia solo gli ID modificati offline (dirtyIds) così vecchie cache locali non possono mai ricreare righe rimosse
 * - Deduplicazione automatica per ID su caricamento, pull e push + protezione anti-doppio-invio nei form
 */

(function () {
  'use strict';

  // --- CONFIGURAZIONE GOOGLE APPS SCRIPT ---
  const DEFAULT_SYNC_URL = 'https://script.google.com/macros/s/AKfycbxA6uG7zWv4GIJPiy5YTBuCmgWo0baDoi01cG5k3zpVpHkgTlNzJQ9O9Blt9yEERg-Khg/exec';
  const STORAGE_ITEMS_KEY = 'burjassot_shopping_items_v5';
  const STORAGE_WORKS_KEY = 'burjassot_renovation_works_v5';
  const STORAGE_FIN_KEY = 'burjassot_financings_v5';
  const STORAGE_TOMBSTONES_KEY = 'burjassot_tombstones_v5';
  const STORAGE_DIRTY_KEY = 'burjassot_dirty_v54';
  const STORAGE_DIRTY_IDS_KEY = 'burjassot_dirty_ids_v61';
  const STORAGE_UNDELETE_KEY = 'burjassot_undelete_v54';

  // --- STATO APPLICAZIONE ---
  let items = [];
  let works = [];
  let financings = [];
  let tombstones = new Set();
  let dirtyIds = new Set();        // solo gli ID modificati/creati localmente e non ancora confermati
  let undeleteQueue = new Set();   // ID da togliere dal cestino del foglio (solo ripristino backup esplicito)
  let dirty = false;               // true = ci sono modifiche locali non ancora confermate dal foglio
  let changeCounter = 0;
  let hasPulledOnce = false;       // non si invia nulla al foglio prima di aver letto il foglio almeno una volta
  let lastPullTimestamp = 0;
  let currentTab = 'materials'; // 'materials' | 'works' | 'purchase' | 'financings'

  // Filtri Materiali
  let matViewMode = 'list'; // 'list' | 'store' | 'room' | 'payment'
  let currentFilterRoom = 'all';
  let currentFilterStatus = 'all';
  let currentFilterStore = 'all';
  let currentFilterPayment = 'all';
  let currentFilterPriority = 'all';
  let currentFilterPriceRange = 'all';
  let currentSearchQuery = '';
  let currentSort = 'priority-desc';

  // Filtri Lavori
  let worksViewMode = 'list'; // 'list' | 'worker' | 'status'
  let currentWorksSearchQuery = '';
  let currentWorksStatus = 'all';
  let currentWorksDue = 'all';
  let currentWorksWorker = 'all';
  let currentWorksPriceRange = 'all';
  let currentWorksSort = 'due-desc';

  // Filtri Spese Compravendita
  let purchaseViewMode = 'list'; // 'list' | 'store' | 'payment'
  let currentPurchaseSearchQuery = '';
  let currentPurchaseStore = 'all';
  let currentPurchasePayment = 'all';
  let currentPurchaseStatus = 'all';
  let currentPurchaseSort = 'price-desc';

  // Finanziamenti espansi
  const expandedFinancingIds = new Set();

  // Stato sincronizzazione e UI
  let isPushing = false;
  let isPulling = false;
  let pushPending = false;
  let lastPushTimestamp = 0;
  let autoSyncDebounceTimer = null;
  let isAnyModalOpen = false;
  let deferredInstallPrompt = null;
  let selectedWorkForPayment = null;

  // --- ELEMENTI DOM ---
  const elements = {
    btnInstallHeader: document.getElementById('btn-install-header'),
    btnOpenShare: document.getElementById('btn-open-share'),
    btnOpenSync: document.getElementById('btn-open-sync'),
    btnOpenSettings: document.getElementById('btn-open-settings'),
    syncIcon: document.getElementById('sync-icon'),
    syncStatusIndicator: document.getElementById('sync-status-indicator'),
    headerSyncCaption: document.getElementById('header-sync-caption'),

    // Quadro Globale
    statGrandTotal: document.getElementById('stat-grand-total'),
    statGlobalProgress: document.getElementById('stat-global-progress'),
    statGlobalFinanced: document.getElementById('stat-global-financed'),
    statMonthlyRateSub: document.getElementById('stat-monthly-rate-sub'),
    statGlobalPaidCash: document.getElementById('stat-global-paid-cash'),
    statGlobalRemainCash: document.getElementById('stat-global-remain-cash'),

    // 4 Tab
    tabMaterials: document.getElementById('tab-materials'),
    tabWorks: document.getElementById('tab-works'),
    tabPurchase: document.getElementById('tab-purchase'),
    tabFinancings: document.getElementById('tab-financings'),
    badgeMaterialsCount: document.getElementById('badge-materials-count'),
    badgeWorksCount: document.getElementById('badge-works-count'),
    badgePurchaseCount: document.getElementById('badge-purchase-count'),
    badgeFinancingsCount: document.getElementById('badge-financings-count'),

    // Submetriche
    submetricsMaterials: document.getElementById('submetrics-materials'),
    statMatTotal: document.getElementById('stat-mat-total'),
    statMatCount: document.getElementById('stat-mat-count'),
    statMatPaid: document.getElementById('stat-mat-paid'),
    statMatFinanced: document.getElementById('stat-mat-financed'),

    submetricsWorks: document.getElementById('submetrics-works'),
    statWorksTotal: document.getElementById('stat-works-total'),
    statWorksCount: document.getElementById('stat-works-count'),
    statWorksPaid: document.getElementById('stat-works-paid'),
    statWorksDue: document.getElementById('stat-works-due'),

    submetricsPurchase: document.getElementById('submetrics-purchase'),
    statPurchaseTotal: document.getElementById('stat-purchase-total'),
    statPurchaseCount: document.getElementById('stat-purchase-count'),
    statPurchasePaid: document.getElementById('stat-purchase-paid'),
    statPurchaseDue: document.getElementById('stat-purchase-due'),

    submetricsFinancings: document.getElementById('submetrics-financings'),
    statFinTotal: document.getElementById('stat-fin-total'),
    statFinPlansCount: document.getElementById('stat-fin-plans-count'),
    statFinMonthlyTotal: document.getElementById('stat-fin-monthly-total'),
    statFinInterestTotal: document.getElementById('stat-fin-interest-total'),

    // Filtri
    filtersMaterialsSection: document.getElementById('filters-materials-section'),
    filtersWorksSection: document.getElementById('filters-works-section'),
    filtersPurchaseSection: document.getElementById('filters-purchase-section'),
    filtersFinancingsSection: document.getElementById('filters-financings-section'),
    btnCreateFinTop: document.getElementById('btn-create-fin-top'),

    // Filtri Materiali
    searchInput: document.getElementById('search-input'),
    searchClearBtn: document.getElementById('search-clear-btn'),
    btnToggleMatFilters: document.getElementById('btn-toggle-mat-filters'),
    matFiltersCollapse: document.getElementById('mat-filters-collapse'),
    badgeMatActiveFilters: document.getElementById('badge-mat-active-filters'),
    matViewSwitcher: document.getElementById('mat-view-switcher'),
    roomPills: document.querySelectorAll('#room-pills-container .filter-pill'),
    filterStore: document.getElementById('filter-store'),
    filterPayment: document.getElementById('filter-payment'),
    filterPriority: document.getElementById('filter-priority'),
    filterPriceRange: document.getElementById('filter-price-range'),
    filterStatus: document.getElementById('filter-status'),
    sortItems: document.getElementById('sort-items'),
    matResultsSummary: document.getElementById('mat-results-summary'),
    matActiveChips: document.getElementById('mat-active-chips'),
    btnResetFiltersMat: document.getElementById('btn-reset-filters-mat'),

    // Filtri Lavori
    searchWorksInput: document.getElementById('search-works-input'),
    searchWorksClearBtn: document.getElementById('search-works-clear-btn'),
    btnToggleWorksFilters: document.getElementById('btn-toggle-works-filters'),
    worksFiltersCollapse: document.getElementById('works-filters-collapse'),
    badgeWorksActiveFilters: document.getElementById('badge-works-active-filters'),
    worksViewSwitcher: document.getElementById('works-view-switcher'),
    workerPillsContainer: document.getElementById('worker-pills-container'),
    filterWorksStatus: document.getElementById('filter-works-status'),
    filterWorksDue: document.getElementById('filter-works-due'),
    filterWorksWorker: document.getElementById('filter-works-worker'),
    filterWorksPrice: document.getElementById('filter-works-price'),
    sortWorks: document.getElementById('sort-works'),
    worksResultsSummary: document.getElementById('works-results-summary'),
    worksActiveChips: document.getElementById('works-active-chips'),
    btnResetFiltersWorks: document.getElementById('btn-reset-filters-works'),

    // Filtri Spese Compravendita
    searchPurchaseInput: document.getElementById('search-purchase-input'),
    searchPurchaseClearBtn: document.getElementById('search-purchase-clear-btn'),
    btnTogglePurchaseFilters: document.getElementById('btn-toggle-purchase-filters'),
    purchaseFiltersCollapse: document.getElementById('purchase-filters-collapse'),
    badgePurchaseActiveFilters: document.getElementById('badge-purchase-active-filters'),
    purchaseViewSwitcher: document.getElementById('purchase-view-switcher'),
    filterPurchaseStore: document.getElementById('filter-purchase-store'),
    filterPurchasePayment: document.getElementById('filter-purchase-payment'),
    filterPurchaseStatus: document.getElementById('filter-purchase-status'),
    sortPurchase: document.getElementById('sort-purchase'),
    purchaseResultsSummary: document.getElementById('purchase-results-summary'),
    purchaseActiveChips: document.getElementById('purchase-active-chips'),
    btnResetFiltersPurchase: document.getElementById('btn-reset-filters-purchase'),

    // Liste
    itemsContainer: document.getElementById('items-list-container'),
    worksContainer: document.getElementById('works-list-container'),
    purchaseContainer: document.getElementById('purchase-list-container'),
    financingsContainer: document.getElementById('financings-list-container'),

    // FAB
    fabAddMain: document.getElementById('fab-add-main'),
    fabLabel: document.getElementById('fab-label'),

    // Modal Materiale
    modalItem: document.getElementById('modal-item'),
    modalItemTitle: document.getElementById('modal-item-title'),
    formItem: document.getElementById('form-item'),
    itemIdInput: document.getElementById('item-id'),
    itemNameInput: document.getElementById('item-name'),
    itemRoomSelect: document.getElementById('item-room'),
    itemStoreInput: document.getElementById('item-store'),
    itemPriceInput: document.getElementById('item-price'),
    itemQuantityInput: document.getElementById('item-quantity'),
    itemPaymentStatusSelect: document.getElementById('item-payment-status'),
    groupSelectFinancing: document.getElementById('group-select-financing'),
    itemFinancingSelect: document.getElementById('item-financing-select'),
    itemDimensionsInput: document.getElementById('item-dimensions'),
    itemColorInput: document.getElementById('item-color'),
    itemPrioritySelect: document.getElementById('item-priority'),
    itemStatusSelect: document.getElementById('item-status'),
    itemLinkInput: document.getElementById('item-link'),
    itemNotesInput: document.getElementById('item-notes'),
    btnCloseItemModal: document.getElementById('btn-close-item-modal'),
    btnCancelItem: document.getElementById('btn-cancel-item'),

    // Modal Lavoro
    modalWork: document.getElementById('modal-work'),
    modalWorkTitle: document.getElementById('modal-work-title'),
    formWork: document.getElementById('form-work'),
    workIdInput: document.getElementById('work-id'),
    workTitleInput: document.getElementById('work-title'),
    workWorkerInput: document.getElementById('work-worker'),
    workTotalPriceInput: document.getElementById('work-total-price'),
    workPaidAmountInput: document.getElementById('work-paid-amount'),
    workLiveDue: document.getElementById('work-live-due'),
    workStatusSelect: document.getElementById('work-status'),
    workNotesInput: document.getElementById('work-notes'),
    btnCloseWorkModal: document.getElementById('btn-close-work-modal'),
    btnCancelWork: document.getElementById('btn-cancel-work'),

    // Modal Spesa Compravendita
    modalPurchase: document.getElementById('modal-purchase'),
    modalPurchaseTitle: document.getElementById('modal-purchase-title'),
    formPurchase: document.getElementById('form-purchase'),
    purchaseIdInput: document.getElementById('purchase-id'),
    purchaseNameInput: document.getElementById('purchase-name'),
    purchaseStoreInput: document.getElementById('purchase-store'),
    purchasePriceInput: document.getElementById('purchase-price'),
    purchaseQuantityInput: document.getElementById('purchase-quantity'),
    purchasePaymentStatusSelect: document.getElementById('purchase-payment-status'),
    purchaseStatusSelect: document.getElementById('purchase-status'),
    purchaseLinkInput: document.getElementById('purchase-link'),
    purchaseNotesInput: document.getElementById('purchase-notes'),
    btnClosePurchaseModal: document.getElementById('btn-close-purchase-modal'),
    btnCancelPurchase: document.getElementById('btn-cancel-purchase'),

    // Modal Finanziamento
    modalFinancing: document.getElementById('modal-financing'),
    modalFinTitle: document.getElementById('modal-fin-title'),
    formFinancing: document.getElementById('form-financing'),
    finIdInput: document.getElementById('fin-id'),
    finNameInput: document.getElementById('fin-name'),
    finAmountInput: document.getElementById('fin-amount'),
    finAutoCapital: document.getElementById('fin-auto-capital'),
    finAmountHint: document.getElementById('fin-amount-hint'),
    finInstallmentsSelect: document.getElementById('fin-installments'),
    finInterestTypeSelect: document.getElementById('fin-interest-type'),
    groupFinInterestVal: document.getElementById('group-fin-interest-val'),
    lblFinInterestVal: document.getElementById('lbl-fin-interest-val'),
    finInterestValInput: document.getElementById('fin-interest-val'),
    finPreviewMonthly: document.getElementById('fin-preview-monthly'),
    finPreviewInterests: document.getElementById('fin-preview-interests'),
    finPreviewTotal: document.getElementById('fin-preview-total'),
    finStartDateInput: document.getElementById('fin-start-date'),
    finNotesInput: document.getElementById('fin-notes'),
    btnCloseFinModal: document.getElementById('btn-close-fin-modal'),
    btnCancelFin: document.getElementById('btn-cancel-fin'),

    // Modal Acconto Lavoro
    modalWorkPayment: document.getElementById('modal-work-payment'),
    workPaySubtitle: document.getElementById('work-pay-subtitle'),
    workQuickPayAmount: document.getElementById('work-quick-pay-amount'),
    btnWorkPayFull: document.getElementById('btn-work-pay-full'),
    btnCloseWorkPayModal: document.getElementById('btn-close-work-pay-modal'),
    btnCancelWorkPay: document.getElementById('btn-cancel-work-pay'),
    btnConfirmWorkPay: document.getElementById('btn-confirm-work-pay'),

    // Modal Sync
    modalSync: document.getElementById('modal-sync'),
    syncScriptUrlInput: document.getElementById('sync-script-url'),
    btnForceSync: document.getElementById('btn-force-sync'),
    btnCloseSyncModal: document.getElementById('btn-close-sync-modal'),
    btnCloseSync: document.getElementById('btn-close-sync'),
    btnExportBackup: document.getElementById('btn-export-backup'),
    btnImportBackupTrigger: document.getElementById('btn-import-backup-trigger'),
    importBackupFile: document.getElementById('import-backup-file'),
    iosHelper: document.getElementById('ios-helper'),

    // Modal Settings
    modalSettings: document.getElementById('modal-settings'),
    btnCloseSettingsModal: document.getElementById('btn-close-settings-modal'),
    btnCloseSettings: document.getElementById('btn-close-settings'),
    btnDangerResetAll: document.getElementById('btn-danger-reset-all'),
    btnDangerResetMaterials: document.getElementById('btn-danger-reset-materials'),
    btnDangerResetWorks: document.getElementById('btn-danger-reset-works'),
    settingsCountMat: document.getElementById('settings-count-mat'),
    settingsCountWorks: document.getElementById('settings-count-works'),
    btnSettingsExportBackup: document.getElementById('btn-settings-export-backup'),
    btnSettingsImportBackupTrigger: document.getElementById('btn-settings-import-backup-trigger'),

    // Modal Share
    modalShare: document.getElementById('modal-share'),
    btnCloseShareModal: document.getElementById('btn-close-share-modal'),
    btnCloseShare: document.getElementById('btn-close-share'),
    btnShareWhatsapp: document.getElementById('btn-share-whatsapp'),
    btnCopyClipboard: document.getElementById('btn-copy-clipboard'),
    btnExportCsv: document.getElementById('btn-export-csv'),

    pwaInstallBanner: document.getElementById('pwa-install-banner'),
    btnPwaInstall: document.getElementById('btn-pwa-install'),
    btnPwaDismiss: document.getElementById('btn-pwa-dismiss'),
    toastContainer: document.getElementById('toast-container')
  };

  // --- AVVIO APP ---
  function init() {
    loadLocalData();
    setupEventListeners();
    setupPWA();
    renderAll();

    // Sincronizzazione immediata all'apertura
    pullFromCloud({ silent: true });

    // POLLING CONTINUO AUTOMATICO: ogni 5 secondi controlla il server
    setInterval(() => {
      if (!isAnyModalOpen && !isPushing) {
        pullFromCloud({ silent: true });
      } else if (dirty && hasPulledOnce && !isPushing) {
        pushToCloud({ silent: true });   // modale aperta ma ci sono modifiche in sospeso: salva comunque
      }
    }, 5000);

    // RISVEGLIO ISTANTANEO: quando torni sull'app o cambi finestra, sincronizza (con cooldown anti-raffica)!
    window.addEventListener('focus', () => {
      if (!isAnyModalOpen && Date.now() - lastPullTimestamp > 1500) pullFromCloud({ silent: true });
    });

    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && !isAnyModalOpen && Date.now() - lastPullTimestamp > 1500) {
        pullFromCloud({ silent: true });
      }
    });
  }

  // --- CARICAMENTO & SALVATAGGIO LOCALE ---
  function loadLocalData() {
    try {
      const rawT = localStorage.getItem(STORAGE_TOMBSTONES_KEY);
      tombstones = new Set(rawT ? JSON.parse(rawT) : []);
    } catch (e) { tombstones = new Set(); }

    try {
      const rawI = localStorage.getItem(STORAGE_ITEMS_KEY);
      items = dedupeById(rawI ? JSON.parse(rawI) : [], tombstones);
    } catch (e) { items = []; }

    try {
      const rawW = localStorage.getItem(STORAGE_WORKS_KEY);
      works = dedupeById(rawW ? JSON.parse(rawW) : [], tombstones);
    } catch (e) { works = []; }

    try {
      const rawF = localStorage.getItem(STORAGE_FIN_KEY);
      financings = dedupeById(rawF ? JSON.parse(rawF) : [], tombstones);
    } catch (e) { financings = []; }

    try { dirty = localStorage.getItem(STORAGE_DIRTY_KEY) === '1'; } catch (e) { dirty = false; }
    try {
      const rawD = localStorage.getItem(STORAGE_DIRTY_IDS_KEY);
      dirtyIds = new Set(rawD ? JSON.parse(rawD) : []);
    } catch (e) { dirtyIds = new Set(); }
    try {
      const rawU = localStorage.getItem(STORAGE_UNDELETE_KEY);
      undeleteQueue = new Set(rawU ? JSON.parse(rawU) : []);
    } catch (e) { undeleteQueue = new Set(); }
  }

  function setDirty(v) {
    dirty = !!v;
    try { localStorage.setItem(STORAGE_DIRTY_KEY, dirty ? '1' : '0'); } catch (e) { /* ignore */ }
  }
  function saveDirtyIds() {
    try { localStorage.setItem(STORAGE_DIRTY_IDS_KEY, JSON.stringify(Array.from(dirtyIds))); } catch (e) { /* ignore */ }
  }
  function markDirtyId(idOrList) {
    const arr = Array.isArray(idOrList) ? idOrList : [idOrList];
    arr.forEach(id => { if (id) dirtyIds.add(String(id)); });
    saveDirtyIds();
  }
  function saveUndeleteQueue() {
    try { localStorage.setItem(STORAGE_UNDELETE_KEY, JSON.stringify(Array.from(undeleteQueue))); } catch (e) { /* ignore */ }
  }

  function saveLocalStateOnly() {
    items = dedupeById(items, tombstones);
    works = dedupeById(works, tombstones);
    financings = dedupeById(financings, tombstones);
    localStorage.setItem(STORAGE_ITEMS_KEY, JSON.stringify(items));
    localStorage.setItem(STORAGE_WORKS_KEY, JSON.stringify(works));
    localStorage.setItem(STORAGE_FIN_KEY, JSON.stringify(financings));
    localStorage.setItem(STORAGE_TOMBSTONES_KEY, JSON.stringify(Array.from(tombstones)));
    saveDirtyIds();
  }

  function onDataChangedByUser(changedIds) {
    changeCounter++;
    setDirty(true);
    if (changedIds) markDirtyId(changedIds);
    syncFinancingTotals();   // capitale / rata dei finanziamenti sempre allineati agli articoli
    saveLocalStateOnly();
    renderAll();
    triggerSyncPush();
  }

  function triggerSyncPush() {
    clearTimeout(autoSyncDebounceTimer);
    autoSyncDebounceTimer = setTimeout(() => {
      pushToCloud({ silent: true });
    }, 300);
  }

  // --- MOTORE DI SINCRONIZZAZIONE SICURO (PULL & PUSH) ---
  // <MERGE-START>
  function tsOf(o) {
    const t = Date.parse(o && o.updatedAt);
    return Number.isFinite(t) ? t : 0;
  }
  // Deduplica una lista per ID mantenendo la voce con timestamp più recente
  function dedupeById(list, blocked) {
    const out = new Map();
    (Array.isArray(list) ? list : []).forEach(o => {
      if (!o || !o.id) return;
      const id = String(o.id);
      if (blocked && blocked.has(id)) return;
      const prev = out.get(id);
      if (!prev || tsOf(o) >= tsOf(prev)) out.set(id, o);
    });
    return Array.from(out.values());
  }
  // Unisce i dati remoti con SOLO le modifiche locali effettive (evita che vecchie cache ricreino righe rimosse)
  function mergeById(local, remote, blocked, onlyDirtySet) {
    const out = new Map();
    (remote || []).forEach(r => {
      if (!r || !r.id) return;
      const id = String(r.id);
      if (blocked && blocked.has(id)) return;
      const prev = out.get(id);
      if (!prev || tsOf(r) >= tsOf(prev)) out.set(id, r);
    });
    (local || []).forEach(o => {
      if (!o || !o.id) return;
      const id = String(o.id);
      if (blocked && blocked.has(id)) return;
      if (onlyDirtySet && !onlyDirtySet.has(id)) return;
      const r = out.get(id);
      if (!r || tsOf(o) > tsOf(r)) out.set(id, o);
    });
    return Array.from(out.values());
  }
  // true se nella lista unita c'e' qualcosa che il foglio non ha, o ha in versione piu' vecchia
  function needsPushList(merged, remote) {
    const m = new Map((remote || []).map(r => [r.id, r]));
    return merged.some(o => { const r = m.get(o.id); return !r || tsOf(o) > tsOf(r); });
  }
  // <MERGE-END>

  function timeLabel() {
    return new Date().toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  }

  // 1. PULL (scarica dal Google Sheet e aggiorna lo stato locale senza resuscitare dati vecchi)
  async function pullFromCloud(options = {}) {
    if (isPulling || isPushing) return;
    if (Date.now() - lastPushTimestamp < 2000) return;

    isPulling = true;
    lastPullTimestamp = Date.now();
    let needsPush = false;

    try {
      const res = await fetch(DEFAULT_SYNC_URL + '?t=' + Date.now(), {
        method: 'GET',
        headers: { 'Accept': 'application/json' }
      });

      const data = await res.json();

      if (data && data.status === 'success') {
        let changed = false;

        // ID eliminati definitivamente sul foglio (cestino)
        const serverDeleted = new Set((data.deletedIds || []).map(String));

        // Un ID già confermato nel cestino del server non va mai ripristinato automaticamente
        // (solo importBackupJson usa undeleteQueue esplicitamente)
        const blocked = new Set(tombstones);
        serverDeleted.forEach(id => {
          if (!undeleteQueue.has(id)) {
            blocked.add(id);
            dirtyIds.delete(id);
          }
        });
        // Se esiste una cancellazione locale in sospeso su un ID, il blocco locale resta attivo finché il push non va
        dirtyIds.forEach(id => { if (tombstones.has(id)) dirtyIds.delete(id); });

        const hasLocalDirtyWork = dirty || dirtyIds.size > 0;
        const onlyDirtySet = dirtyIds.size > 0 ? dirtyIds : null;

        const apply = (localArr, remoteArr) => {
          if (!Array.isArray(remoteArr)) return dedupeById(localArr, blocked);
          const next = hasLocalDirtyWork
            ? mergeById(localArr, remoteArr, blocked, onlyDirtySet)
            : dedupeById(remoteArr, blocked);
          if (hasLocalDirtyWork && needsPushList(next, remoteArr)) needsPush = true;
          if (JSON.stringify(next) !== JSON.stringify(localArr)) changed = true;
          return next;
        };
        items = apply(items, data.items);
        works = apply(works, data.works);
        financings = apply(financings, data.financings);

        // Eliminazioni locali già confermate sul foglio: non servono più
        serverDeleted.forEach(id => { if (tombstones.has(id)) tombstones.delete(id); });
        if (tombstones.size > 0) needsPush = true;       // eliminazione non ancora arrivata al foglio
        if (undeleteQueue.size > 0) needsPush = true;

        hasPulledOnce = true;
        if (!needsPush && dirty) {
          dirtyIds.clear();
          setDirty(false);
        }
        if (changed || needsPush) {
          saveLocalStateOnly();
        }
        if (changed) {
          renderAll();
        }

        if (needsPush) {
          setDirty(true);
          pushPending = true;   // viene inviato nel blocco finally
          updateSyncBadge('syncing', 'Salvataggio sul foglio...');
        } else {
          updateSyncBadge('online', `Sincronizzato alle ${timeLabel()}`);
        }
        if (!options.silent) {
          showToast('✅ Dati allineati dal Google Sheet!');
        }
      } else {
        updateSyncBadge('offline', dirty ? '⚠️ Modifiche non ancora salvate sul foglio' : 'Errore risposta server');
      }
    } catch (err) {
      console.warn('Pull error:', err);
      updateSyncBadge('offline', dirty ? '⚠️ Offline: modifiche salvate sul telefono, in attesa di rete' : 'Non connesso al foglio');
    } finally {
      isPulling = false;
      if (pushPending) {
        pushPending = false;
        pushToCloud({ silent: true });
      }
    }
  }

  // 2. PUSH (invia al foglio; il foglio UNISCE, non sostituisce). Resta "in sospeso" finche' non e' confermato.
  async function pushToCloud(options = {}) {
    // Mai inviare prima di aver letto il foglio almeno una volta (un telefono nuovo/vuoto non scrive nulla)
    if (!hasPulledOnce) { pullFromCloud({ silent: true }); return; }
    if (isPushing) {
      pushPending = true;
      return;
    }

    isPushing = true;
    lastPushTimestamp = Date.now();
    const startedAt = changeCounter;
    const sentUndelete = Array.from(undeleteQueue);
    const sentTombstones = Array.from(tombstones);
    const sentDirtyIds = Array.from(dirtyIds);
    updateSyncBadge('syncing', 'Salvataggio sul foglio...');

    try {
      const payload = {
        action: 'sync_all',
        deletedIds: sentTombstones,
        undeleteIds: sentUndelete,
        items: dedupeById(items, tombstones),
        works: dedupeById(works, tombstones),
        financings: dedupeById(financings, tombstones)
      };

      const res = await fetch(DEFAULT_SYNC_URL, {
        method: 'POST',
        headers: {
          'Content-Type': 'text/plain;charset=utf-8'
        },
        body: JSON.stringify(payload)
      });

      let data = null;
      try { data = await res.json(); } catch (e) { data = null; }

      if (data && data.status === 'success') {
        sentUndelete.forEach(id => undeleteQueue.delete(id));
        sentDirtyIds.forEach(id => dirtyIds.delete(id));
        saveUndeleteQueue();
        saveDirtyIds();
        if (changeCounter === startedAt && tombstones.size === 0 && dirtyIds.size === 0) setDirty(false);
        updateSyncBadge('online', `Sincronizzato alle ${timeLabel()}`);
        if (!options.silent) showToast('✅ Modifiche salvate sul Google Sheet!');
      } else if (data && data.status === 'error') {
        console.warn('Push rifiutato:', data.message);
        lastPushTimestamp = 0;
        updateSyncBadge('offline', '⚠️ Salvataggio non riuscito, riprovo...');
      } else {
        // Risposta non leggibile: il foglio potrebbe aver salvato comunque. Resta "in sospeso"
        // e il prossimo controllo (pull) verifica se i dati sono davvero arrivati.
        updateSyncBadge('syncing', 'Verifica salvataggio...');
      }
    } catch (err) {
      console.warn('Push error:', err);
      lastPushTimestamp = 0;   // invio fallito: nessuna attesa, si puo' ritentare subito
      updateSyncBadge('offline', '⚠️ Modifiche salvate sul telefono, in attesa di rete');
    } finally {
      isPushing = false;
      if (pushPending) {
        pushPending = false;
        pushToCloud({ silent: true });
      }
    }
  }

  // Chiamata GET diretta per eliminazione immediata garantita al 100%
  function sendDirectDeleteGet(id) {
    fetch(`${DEFAULT_SYNC_URL}?action=delete&id=${encodeURIComponent(id)}&t=${Date.now()}`, {
      method: 'GET',
      mode: 'no-cors'
    }).catch(() => {});
  }

  function updateSyncBadge(status, captionText) {
    elements.syncStatusIndicator.className = 'sync-status-dot';
    if (status === 'online') {
      elements.syncStatusIndicator.classList.add('status-online');
      elements.syncStatusIndicator.title = 'Sincronizzato online in tempo reale';
      elements.syncIcon.style.animation = 'none';
      if (captionText) elements.headerSyncCaption.textContent = captionText;
    } else if (status === 'syncing') {
      elements.syncStatusIndicator.classList.add('status-syncing');
      elements.syncStatusIndicator.title = 'Sincronizzazione in corso...';
      elements.syncIcon.style.animation = 'spin 1s linear infinite';
      if (captionText) elements.headerSyncCaption.textContent = captionText;
    } else {
      elements.syncStatusIndicator.classList.add('status-offline');
      elements.syncStatusIndicator.title = 'Offline o errore sincronizzazione';
      elements.syncIcon.style.animation = 'none';
      if (captionText) elements.headerSyncCaption.textContent = captionText;
    }
  }

  // --- CLASSIFICAZIONE SPESE COMPRAVENDITA VS MATERIALI ---
  function isPurchaseCostItem(it) {
    if (!it) return false;
    const room = String(it.room || '').trim().toLowerCase();
    if (room === 'compravendita') return true;
    const name = String(it.name || '').trim().toLowerCase();
    return name.startsWith('spese compravendita');
  }

  function getMaterialItems() {
    return items.filter(it => !isPurchaseCostItem(it));
  }

  function getPurchaseItems() {
    return items.filter(it => isPurchaseCostItem(it));
  }

  // --- RENDER GENERALE & CONTABILITÀ ---
  function renderAll() {
    updateRoomPillsCounts();
    updateStoreFilterOptions();
    updateWorkerFilterOptions();
    updatePurchaseStoreFilterOptions();
    renderGlobalAccounting();
    if (currentTab === 'materials') {
      renderMaterialsList();
    } else if (currentTab === 'works') {
      renderWorksList();
    } else if (currentTab === 'purchase') {
      renderPurchaseList();
    } else {
      renderFinancingsSubmetrics();
      renderFinancingsList();
    }
  }

  // --- CALCOLO AUTOMATICO FINANZIAMENTI ---
  // Capitale = somma (prezzo x quantita') degli articoli "Finanziati" collegati al piano.
  // Interessi, totale e rata si ricalcolano da quel capitale. Se "capitale automatico" e' spento
  // (o il piano e' vecchio e senza articoli) si usa l'importo scritto a mano.
  const round2 = (x) => Math.round((Number(x) || 0) * 100) / 100;

  function calcFinancing(fin) {
    const linked = items.filter(it => it.financingId === fin.id && it.paymentStatus === 'financed');
    const linkedSum = linked.reduce((a, it) => a + (Number(it.price) || 0) * (Number(it.quantity) || 1), 0);
    const auto = fin.autoCapital === undefined ? linked.length > 0 : !!fin.autoCapital;
    const capital = auto ? linkedSum : (Number(fin.totalAmount) || 0);
    const rateCount = Number(fin.installmentsCount) || 10;
    const iv = Number(fin.interestValue) || 0;
    let interests = 0;
    if (fin.interestType === 'percent') interests = capital * (iv / 100);
    else if (fin.interestType === 'fixed') interests = iv;
    const total = capital + interests;
    const monthly = rateCount > 0 ? total / rateCount : 0;
    return { capital, interests, total, monthly, rateCount, linked, linkedSum, auto };
  }

  // Tiene allineati anche i valori salvati (e quindi il foglio Google) dopo ogni modifica dell'utente
  function syncFinancingTotals() {
    let touched = false;
    financings.forEach(f => {
      const c = calcFinancing(f);
      let changed = false;
      if (f.autoCapital === undefined && c.auto) { f.autoCapital = true; changed = true; }
      if (c.auto) {
        if (Math.abs((Number(f.totalAmount) || 0) - c.capital) > 0.005 ||
            Math.abs((Number(f.totalWithInterest) || 0) - c.total) > 0.005 ||
            Math.abs((Number(f.monthlyInstallment) || 0) - c.monthly) > 0.005) {
          f.totalAmount = round2(c.capital);
          f.totalWithInterest = round2(c.total);
          f.monthlyInstallment = round2(c.monthly);
          changed = true;
        }
      }
      if (changed) {
        f.updatedAt = new Date().toISOString();
        markDirtyId(f.id);
        touched = true;
      }
    });
    return touched;
  }

  // 1. QUADRO GLOBALE (Materiali + Lavori + Spese Compravendita + Finanziamenti)
  function renderGlobalAccounting() {
    const materialItems = getMaterialItems();
    const purchaseItems = getPurchaseItems();

    let matTotal = 0;
    let matFinanced = 0;
    let matPaidCash = 0;
    let matToPayCash = 0;

    materialItems.forEach(it => {
      const cost = (Number(it.price) || 0) * (Number(it.quantity) || 1);
      matTotal += cost;
      if (it.paymentStatus === 'financed') {
        matFinanced += cost;
      } else if (it.paymentStatus === 'paid_cash') {
        matPaidCash += cost;
      } else {
        matToPayCash += cost;
      }
    });

    let purchaseTotal = 0;
    let purchaseFinanced = 0;
    let purchasePaidCash = 0;
    let purchaseToPayCash = 0;

    purchaseItems.forEach(it => {
      const cost = (Number(it.price) || 0) * (Number(it.quantity) || 1);
      purchaseTotal += cost;
      if (it.paymentStatus === 'financed') {
        purchaseFinanced += cost;
      } else if (it.paymentStatus === 'paid_cash') {
        purchasePaidCash += cost;
      } else {
        purchaseToPayCash += cost;
      }
    });

    let worksTotal = 0;
    let worksPaid = 0;
    let worksDue = 0;

    works.forEach(w => {
      const conc = Number(w.totalPrice) || 0;
      const pag = Number(w.paidAmount) || 0;
      worksTotal += conc;
      worksPaid += pag;
      worksDue += Math.max(0, conc - pag);
    });

    let totalMonthlyRates = 0;
    let totalFinancedCapital = 0;
    financings.forEach(f => {
      const c = calcFinancing(f);
      totalMonthlyRates += c.monthly;
      totalFinancedCapital += c.capital;
    });

    const displayedFinanced = Math.max(matFinanced + purchaseFinanced, totalFinancedCapital);
    const grandTotal = matTotal + worksTotal + purchaseTotal;
    const globalPaidCash = matPaidCash + worksPaid + purchasePaidCash;
    const globalRemainCash = matToPayCash + worksDue + purchaseToPayCash;

    const completedBudget = matPaidCash + displayedFinanced + worksPaid + purchasePaidCash;
    const progressPercent = grandTotal > 0 ? Math.min(100, Math.round((completedBudget / grandTotal) * 100)) : 0;

    elements.statGrandTotal.textContent = formatCurrency(grandTotal);
    elements.statGlobalFinanced.textContent = formatCurrency(displayedFinanced);
    elements.statMonthlyRateSub.textContent = `Tot. rate: ${formatCurrency(totalMonthlyRates)} / mese`;
    elements.statGlobalPaidCash.textContent = formatCurrency(globalPaidCash);
    elements.statGlobalRemainCash.textContent = formatCurrency(globalRemainCash);
    elements.statGlobalProgress.textContent = progressPercent + '%';

    elements.badgeMaterialsCount.textContent = materialItems.length;
    elements.badgeWorksCount.textContent = works.length;
    if (elements.badgePurchaseCount) elements.badgePurchaseCount.textContent = purchaseItems.length;
    elements.badgeFinancingsCount.textContent = financings.length;
  }

  // Submetriche Materiali (calcolate sui risultati filtrati attivi)
  function renderMaterialsSubmetrics(filteredList) {
    const allMat = getMaterialItems();
    const list = Array.isArray(filteredList) ? filteredList : getFilteredMaterials();
    const isFiltered = hasActiveMaterialsFilters();
    let matTotal = 0, matPaid = 0, matFinanced = 0;
    list.forEach(it => {
      const cost = (Number(it.price) || 0) * (Number(it.quantity) || 1);
      matTotal += cost;
      if (it.paymentStatus === 'paid_cash') matPaid += cost;
      if (it.paymentStatus === 'financed') matFinanced += cost;
    });

    elements.statMatTotal.textContent = formatCurrency(matTotal);
    elements.statMatCount.textContent = isFiltered
      ? `${list.length} di ${allMat.length} articoli (filtrati)`
      : `${allMat.length} articoli`;
    elements.statMatPaid.textContent = formatCurrency(matPaid);
    elements.statMatFinanced.textContent = formatCurrency(matFinanced);
    if (elements.submetricsMaterials) {
      elements.submetricsMaterials.classList.toggle('is-filtered', isFiltered);
    }
  }

  // Submetriche Lavori (calcolate sui risultati filtrati attivi)
  function renderWorksSubmetrics(filteredList) {
    const list = Array.isArray(filteredList) ? filteredList : getFilteredWorks();
    const isFiltered = hasActiveWorksFilters();
    let worksTotal = 0, worksPaid = 0, worksDue = 0;
    list.forEach(w => {
      const conc = Number(w.totalPrice) || 0;
      const pag = Number(w.paidAmount) || 0;
      worksTotal += conc;
      worksPaid += pag;
      worksDue += Math.max(0, conc - pag);
    });

    elements.statWorksTotal.textContent = formatCurrency(worksTotal);
    elements.statWorksCount.textContent = isFiltered
      ? `${list.length} di ${works.length} interventi (filtrati)`
      : `${works.length} interventi`;
    elements.statWorksPaid.textContent = formatCurrency(worksPaid);
    elements.statWorksDue.textContent = formatCurrency(worksDue);
    if (elements.submetricsWorks) {
      elements.submetricsWorks.classList.toggle('is-filtered', isFiltered);
    }
  }

  // Submetriche Spese Compravendita (calcolate sui risultati filtrati attivi)
  function renderPurchaseSubmetrics(filteredList) {
    if (!elements.submetricsPurchase) return;
    const allPurchase = getPurchaseItems();
    const list = Array.isArray(filteredList) ? filteredList : getFilteredPurchaseItems();
    const isFiltered = hasActivePurchaseFilters();
    let total = 0, paid = 0, due = 0;
    list.forEach(it => {
      const cost = (Number(it.price) || 0) * (Number(it.quantity) || 1);
      total += cost;
      if (it.paymentStatus === 'paid_cash') paid += cost;
      else if (it.paymentStatus !== 'financed') due += cost;
    });

    elements.statPurchaseTotal.textContent = formatCurrency(total);
    elements.statPurchaseCount.textContent = isFiltered
      ? `${list.length} di ${allPurchase.length} voci (filtrate)`
      : `${allPurchase.length} voci`;
    elements.statPurchasePaid.textContent = formatCurrency(paid);
    elements.statPurchaseDue.textContent = formatCurrency(due);
    elements.submetricsPurchase.classList.toggle('is-filtered', isFiltered);
  }

  // Submetriche Finanziamenti
  function renderFinancingsSubmetrics() {
    let finTotal = 0, monthlyTotal = 0, interestTotal = 0;
    financings.forEach(f => {
      const c = calcFinancing(f);
      finTotal += c.capital;
      monthlyTotal += c.monthly;
      interestTotal += Math.max(0, c.total - c.capital);
    });

    elements.statFinTotal.textContent = formatCurrency(finTotal);
    elements.statFinPlansCount.textContent = `${financings.length} piani attivi`;
    elements.statFinMonthlyTotal.textContent = `${formatCurrency(monthlyTotal)} / mese`;
    elements.statFinInterestTotal.textContent = formatCurrency(interestTotal);
  }

  // --- HELPERS RICERCA & NORMALIZZAZIONE ---
  function normText(s) {
    return String(s || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .trim();
  }

  function matchesSearchTokens(fields, query) {
    const tokens = normText(query).split(/\s+/).filter(Boolean);
    if (tokens.length === 0) return true;
    const hay = normText(fields.filter(Boolean).join(' '));
    return tokens.every(tk => hay.includes(tk));
  }

  function canonStoreName(raw) {
    const st = String(raw || '').trim();
    if (!st) return '';
    const low = normText(st);
    if (low.includes('brico')) return 'Brico Depôt';
    if (low.includes('leroy')) return 'Leroy Merlin';
    if (low === 'ikea' || low.startsWith('ikea ')) return 'IKEA';
    if (low.includes('electro depot') || low.includes('electrodepot')) return 'Electro Depot';
    if (low.includes('jysk')) return 'JYSK';
    if (low.includes('bauhaus')) return 'Bauhaus';
    if (low.includes('obramat') || low.includes('bricomart')) return 'Obramat / Bricomart';
    if (low.includes('amazon')) return 'Amazon';
    if (low.includes('conforama')) return 'Conforama';
    if (low.includes('maisons')) return 'Maisons du Monde';
    return st;
  }

  // --- CONTATORI & OPZIONI FILTRI ---
  function updateRoomPillsCounts() {
    if (!elements.roomPills || !elements.roomPills.length) return;
    const matItems = getMaterialItems();
    const labels = {
      all: 'Tutte le stanze',
      salone: '🛋️ Salone',
      cucina: '🍳 Cucina',
      bagno: '🚿 Bagno',
      camera: '🛏️ Camera da letto',
      corridoio: '🚪 Corridoio / Battiscopa',
      terrazzo: '🪴 Terrazzo',
      altro: '📦 Altro'
    };
    elements.roomPills.forEach(pill => {
      const r = pill.dataset.room;
      const cnt = r === 'all'
        ? matItems.length
        : matItems.filter(it => (it.room || '').toLowerCase() === r.toLowerCase()).length;
      const base = labels[r] || r;
      pill.innerHTML = `${base} <span class="pill-count">(${cnt})</span>`;
    });
  }

  // --- RENDER LISTA MATERIALI ---
  function updateStoreFilterOptions() {
    if (!elements.filterStore) return;
    const currentVal = currentFilterStore || elements.filterStore.value || 'all';
    const matItems = getMaterialItems();
    const mainStores = ['Brico Depôt', 'Leroy Merlin', 'IKEA', 'Electro Depot', 'JYSK', 'Bauhaus', 'Obramat / Bricomart', 'Amazon', 'Conforama', 'Maisons du Monde'];

    const counts = new Map();
    let noStoreCount = 0;
    let otherCount = 0;
    matItems.forEach(it => {
      const c = canonStoreName(it.store);
      if (!c) { noStoreCount++; return; }
      counts.set(c, (counts.get(c) || 0) + 1);
      if (!mainStores.includes(c)) otherCount++;
    });

    let opts = `<option value="all">🏪 Tutti i negozi (${matItems.length})</option>`;
    const icons = { 'Brico Depôt': '🔴 ', 'Electro Depot': '⚡ ', 'JYSK': '🛏️ ' };
    mainStores.forEach(st => {
      const cnt = counts.get(st) || 0;
      if (cnt > 0 || ['Brico Depôt', 'Leroy Merlin', 'IKEA', 'Electro Depot', 'JYSK', 'Amazon'].includes(st)) {
        opts += `<option value="${escapeHtml(st)}">${icons[st] || ''}${escapeHtml(st)} (${cnt})</option>`;
      }
    });

    const customStores = Array.from(counts.keys())
      .filter(st => !mainStores.includes(st) && st.toLowerCase() !== 'altro')
      .sort((a, b) => a.localeCompare(b, 'it'));
    customStores.forEach(st => {
      opts += `<option value="${escapeHtml(st)}">${escapeHtml(st)} (${counts.get(st)})</option>`;
    });

    if (noStoreCount > 0) opts += `<option value="__none__">— Senza negozio (${noStoreCount})</option>`;
    if (otherCount > 0) opts += `<option value="Altro">Altro negozio (${otherCount})</option>`;

    elements.filterStore.innerHTML = opts;
    const validStore = Array.from(elements.filterStore.options).some(o => o.value === currentVal);
    if (validStore) {
      elements.filterStore.value = currentVal;
    } else {
      elements.filterStore.value = 'all';
      currentFilterStore = 'all';
    }
  }

  function updateWorkerFilterOptions() {
    const counts = new Map();
    let noWorkerCount = 0;
    works.forEach(w => {
      const wk = (w.worker || '').trim();
      if (wk) counts.set(wk, (counts.get(wk) || 0) + 1);
      else noWorkerCount++;
    });
    const sortedWorkers = Array.from(counts.keys()).sort((a, b) => a.localeCompare(b, 'it'));

    if (elements.filterWorksWorker) {
      const currentVal = currentWorksWorker || elements.filterWorksWorker.value || 'all';
      let opts = `<option value="all">👷‍♂️ Tutti i professionisti (${works.length})</option>`;
      sortedWorkers.forEach(worker => {
        opts += `<option value="${escapeHtml(worker)}">${escapeHtml(worker)} (${counts.get(worker)})</option>`;
      });
      if (noWorkerCount > 0) {
        opts += `<option value="__none__">— Senza professionista (${noWorkerCount})</option>`;
      }
      elements.filterWorksWorker.innerHTML = opts;
      const valid = Array.from(elements.filterWorksWorker.options).some(o => o.value === currentVal);
      if (valid) elements.filterWorksWorker.value = currentVal;
      else { elements.filterWorksWorker.value = 'all'; currentWorksWorker = 'all'; }
    }

    if (elements.workerPillsContainer) {
      let pillsHtml = `<button type="button" class="filter-pill ${currentWorksWorker === 'all' ? 'active' : ''}" data-worker="all">Tutti <span class="pill-count">(${works.length})</span></button>`;
      sortedWorkers.forEach(worker => {
        pillsHtml += `<button type="button" class="filter-pill ${currentWorksWorker === worker ? 'active' : ''}" data-worker="${escapeHtml(worker)}">👷‍♂️ ${escapeHtml(worker)} <span class="pill-count">(${counts.get(worker)})</span></button>`;
      });
      if (noWorkerCount > 0) {
        pillsHtml += `<button type="button" class="filter-pill ${currentWorksWorker === '__none__' ? 'active' : ''}" data-worker="__none__">Senza prof. <span class="pill-count">(${noWorkerCount})</span></button>`;
      }
      elements.workerPillsContainer.innerHTML = pillsHtml;
    }
  }

  function updatePurchaseStoreFilterOptions() {
    if (!elements.filterPurchaseStore) return;
    const currentVal = currentPurchaseStore || elements.filterPurchaseStore.value || 'all';
    const purItems = getPurchaseItems();
    const counts = new Map();
    purItems.forEach(it => {
      const st = (it.store || '').trim();
      if (st) counts.set(st, (counts.get(st) || 0) + 1);
    });

    let opts = `<option value="all">🏢 Tutti gli enti / fornitori (${purItems.length})</option>`;
    Array.from(counts.keys()).sort((a, b) => a.localeCompare(b, 'it')).forEach(st => {
      opts += `<option value="${escapeHtml(st)}">${escapeHtml(st)} (${counts.get(st)})</option>`;
    });
    elements.filterPurchaseStore.innerHTML = opts;
    if (Array.from(counts.keys()).includes(currentVal)) {
      elements.filterPurchaseStore.value = currentVal;
    } else {
      elements.filterPurchaseStore.value = 'all';
      currentPurchaseStore = 'all';
    }
  }

  function getActiveMaterialsFiltersList() {
    const active = [];
    if (currentSearchQuery) active.push({ key: 'search', label: `🔍 "${currentSearchQuery}"` });
    if (currentFilterRoom !== 'all') active.push({ key: 'room', label: getRoomLabel(currentFilterRoom) });
    if (currentFilterStore !== 'all') active.push({ key: 'store', label: `🏪 ${currentFilterStore === '__none__' ? 'Senza negozio' : currentFilterStore}` });
    if (currentFilterPayment !== 'all') {
      const mapP = { financed: '💳 Finanziato', financed_unlinked: '⚠️ Finanziati senza piano', to_pay: '⏳ Da pagare cash', paid_cash: '💵 Pagato cash' };
      active.push({ key: 'payment', label: mapP[currentFilterPayment] || currentFilterPayment });
    }
    if (currentFilterStatus !== 'all') {
      const mapS = { pending: '⏳ Da comprare', evaluating: '🤔 In valutazione', bought: '✅ Comprati' };
      active.push({ key: 'status', label: mapS[currentFilterStatus] || currentFilterStatus });
    }
    if (currentFilterPriority !== 'all') active.push({ key: 'priority', label: `🏷️ ${currentFilterPriority}` });
    if (currentFilterPriceRange !== 'all') {
      const mapPr = { zero: '🆓 0 €', '0-50': '≤ 50 €', '50-150': '50-150 €', '150-300': '150-300 €', '300-600': '300-600 €', '600+': '> 600 €' };
      active.push({ key: 'price', label: `💶 ${mapPr[currentFilterPriceRange] || currentFilterPriceRange}` });
    }
    return active;
  }

  function getActiveWorksFiltersList() {
    const active = [];
    if (currentWorksSearchQuery) active.push({ key: 'search', label: `🔍 "${currentWorksSearchQuery}"` });
    if (currentWorksWorker !== 'all') active.push({ key: 'worker', label: `👷‍♂️ ${currentWorksWorker === '__none__' ? 'Senza prof.' : currentWorksWorker}` });
    if (currentWorksStatus !== 'all') {
      const mapS = { pending: '⏳ Da iniziare', in_progress: '🔄 In corso', completed: '✅ Terminato' };
      active.push({ key: 'status', label: mapS[currentWorksStatus] || currentWorksStatus });
    }
    if (currentWorksDue !== 'all') {
      const mapD = { with_due: '⚠️ Con saldo dovuto', with_paid: '💵 Con acconto', fully_paid: '✅ Saldati 100%', zero_paid: '⏳ Senza acconto' };
      active.push({ key: 'due', label: mapD[currentWorksDue] || currentWorksDue });
    }
    if (currentWorksPriceRange !== 'all') {
      const mapPr = { '0-100': '≤ 100 €', '100-300': '100-300 €', '300+': '> 300 €' };
      active.push({ key: 'price', label: `💶 ${mapPr[currentWorksPriceRange] || currentWorksPriceRange}` });
    }
    return active;
  }

  function getActivePurchaseFiltersList() {
    const active = [];
    if (currentPurchaseSearchQuery) active.push({ key: 'search', label: `🔍 "${currentPurchaseSearchQuery}"` });
    if (currentPurchaseStore !== 'all') active.push({ key: 'store', label: `🏢 ${currentPurchaseStore}` });
    if (currentPurchasePayment !== 'all') {
      const mapP = { paid_cash: '💵 Già pagate', to_pay: '⏳ Da saldare', financed: '💳 Finanziate' };
      active.push({ key: 'payment', label: mapP[currentPurchasePayment] || currentPurchasePayment });
    }
    if (currentPurchaseStatus !== 'all') {
      const mapS = { bought: '✅ Registrate', evaluating: '🤔 In verifica', pending: '⏳ In sospeso' };
      active.push({ key: 'status', label: mapS[currentPurchaseStatus] || currentPurchaseStatus });
    }
    return active;
  }

  function hasActiveMaterialsFilters() { return getActiveMaterialsFiltersList().length > 0; }
  function hasActiveWorksFilters() { return getActiveWorksFiltersList().length > 0; }
  function hasActivePurchaseFilters() { return getActivePurchaseFiltersList().length > 0; }

  function renderFilterFeedback(type, activeList, summaryText) {
    const mapCfg = {
      mat: { btn: elements.btnResetFiltersMat, badge: elements.badgeMatActiveFilters, toggle: elements.btnToggleMatFilters, chips: elements.matActiveChips, summary: elements.matResultsSummary },
      works: { btn: elements.btnResetFiltersWorks, badge: elements.badgeWorksActiveFilters, toggle: elements.btnToggleWorksFilters, chips: elements.worksActiveChips, summary: elements.worksResultsSummary },
      purchase: { btn: elements.btnResetFiltersPurchase, badge: elements.badgePurchaseActiveFilters, toggle: elements.btnTogglePurchaseFilters, chips: elements.purchaseActiveChips, summary: elements.purchaseResultsSummary }
    }[type];
    if (!mapCfg) return;
    if (mapCfg.summary) mapCfg.summary.textContent = summaryText;
    if (mapCfg.btn) mapCfg.btn.style.display = activeList.length > 0 ? 'inline-flex' : 'none';
    if (mapCfg.badge) {
      mapCfg.badge.textContent = String(activeList.length);
      mapCfg.badge.style.display = activeList.length > 0 ? 'inline-block' : 'none';
    }
    if (mapCfg.toggle) mapCfg.toggle.classList.toggle('has-active', activeList.length > 0);
    if (mapCfg.chips) {
      mapCfg.chips.innerHTML = activeList.map(c =>
        `<button type="button" class="filter-chip" data-clear-${type}="${escapeHtml(c.key)}" title="Rimuovi filtro">${escapeHtml(c.label)} ✕</button>`
      ).join('');
    }
  }

  function updateResetButtonsVisibility() {
    if (elements.btnResetFiltersMat) elements.btnResetFiltersMat.style.display = hasActiveMaterialsFilters() ? 'inline-flex' : 'none';
    if (elements.btnResetFiltersWorks) elements.btnResetFiltersWorks.style.display = hasActiveWorksFilters() ? 'inline-flex' : 'none';
    if (elements.btnResetFiltersPurchase) elements.btnResetFiltersPurchase.style.display = hasActivePurchaseFilters() ? 'inline-flex' : 'none';
  }

  function getFilteredMaterials() {
    return getMaterialItems().filter(item => {
      if (currentFilterRoom !== 'all') {
        if ((item.room || '').toLowerCase() !== currentFilterRoom.toLowerCase()) return false;
      }
      if (currentFilterStatus !== 'all') {
        if (item.status !== currentFilterStatus) return false;
      }
      if (currentFilterPayment !== 'all') {
        if (currentFilterPayment === 'financed_unlinked') {
          if (item.paymentStatus !== 'financed' || item.financingId) return false;
        } else if (item.paymentStatus !== currentFilterPayment) {
          return false;
        }
      }
      if (currentFilterPriority !== 'all') {
        if ((item.priority || '').toLowerCase() !== currentFilterPriority.toLowerCase()) return false;
      }
      if (currentFilterPriceRange !== 'all') {
        const itemPrice = (Number(item.price) || 0) * (Number(item.quantity) || 1);
        if (currentFilterPriceRange === 'zero' && itemPrice > 0) return false;
        if (currentFilterPriceRange === '0-50' && itemPrice > 50) return false;
        if (currentFilterPriceRange === '50-150' && (itemPrice <= 50 || itemPrice > 150)) return false;
        if (currentFilterPriceRange === '150-300' && (itemPrice <= 150 || itemPrice > 300)) return false;
        if (currentFilterPriceRange === '300-600' && (itemPrice <= 300 || itemPrice > 600)) return false;
        if (currentFilterPriceRange === '600+' && itemPrice <= 600) return false;
      }
      if (currentFilterStore !== 'all') {
        const cStore = canonStoreName(item.store);
        if (currentFilterStore === '__none__') {
          if (cStore) return false;
        } else if (currentFilterStore === 'Altro') {
          const mainStores = ['Brico Depôt', 'Leroy Merlin', 'IKEA', 'Electro Depot', 'JYSK', 'Bauhaus', 'Obramat / Bricomart', 'Amazon', 'Conforama', 'Maisons du Monde'];
          if (!cStore || mainStores.includes(cStore)) return false;
        } else {
          if (cStore !== currentFilterStore && normText(item.store) !== normText(currentFilterStore)) return false;
        }
      }
      if (currentSearchQuery) {
        if (!matchesSearchTokens([item.name, item.store, item.room, item.color, item.dimensions, item.financingName, item.notes], currentSearchQuery)) {
          return false;
        }
      }
      return true;
    });
  }

  function renderMaterialCard(item) {
    const isBought = item.status === 'bought';
    const isEvaluating = item.status === 'evaluating';
    const unitPrice = Number(item.price) || 0;
    const quantity = Number(item.quantity) || 1;
    const totalPrice = unitPrice * quantity;

    const roomClass = getRoomBadgeClass(item.room);
    const roomLabel = getRoomLabel(item.room);
    const priorityClass = getPriorityClass(item.priority);
    const isBricoDepot = (item.store || '').toLowerCase().includes('brico');

    let paymentBadge = '';
    if (item.paymentStatus === 'financed') {
      const finPlanName = item.financingName ? `: ${escapeHtml(item.financingName)}` : '';
      paymentBadge = `<span class="tag-badge tag-payment-financed">💳 Finanziato${finPlanName}</span>`;
    } else if (item.paymentStatus === 'paid_cash') {
      paymentBadge = '<span class="tag-badge tag-payment-paid">💵 Pagato Cash</span>';
    } else {
      paymentBadge = '<span class="tag-badge tag-payment-topay">⏳ Da Pagare Cash</span>';
    }

    return `
      <article class="item-card ${isBought ? 'is-bought' : ''} ${isEvaluating ? 'is-evaluating' : ''}" data-id="${item.id}">
        <div class="item-header">
          <div class="item-main-info">
            <button class="btn-checkbox" data-action="toggle-bought" title="${isBought ? 'Segna come da comprare' : 'Segna come comprato'}">
              ${isBought ? '✓' : ''}
            </button>
            <div class="item-title-wrap">
              <span class="item-title-text">${escapeHtml(item.name)}</span>
              <div class="item-tags-row">
                <span class="tag-badge ${roomClass}">${roomLabel}</span>
                ${item.store ? `<span class="tag-badge ${isBricoDepot ? 'tag-store-bricodepot' : 'tag-store'}">🏪 ${escapeHtml(item.store)}</span>` : ''}
                ${paymentBadge}
                <span class="tag-badge ${priorityClass}">● ${escapeHtml(item.priority || 'Media')}</span>
                ${isBought ? '<span class="tag-badge tag-payment-paid">✅ Comprato</span>' : ''}
                ${isEvaluating ? '<span class="tag-badge" style="background:#E0E7FF;color:#3730A3;">🤔 In dubbio</span>' : ''}
              </div>
            </div>
          </div>

          <div class="item-price-box">
            <div class="item-price-main">${formatCurrency(totalPrice)}</div>
            ${quantity > 1 ? `<div class="item-quantity-text">${quantity} × ${formatCurrency(unitPrice)}</div>` : ''}
          </div>
        </div>

        ${item.paymentStatus === 'financed' ? `
          <div class="item-financed-box">
            <span>💳 <strong>Piano Rateale:</strong> ${escapeHtml(item.financingName || 'Non ancora associato a un piano')}</span>
          </div>
        ` : ''}

        ${(item.dimensions || item.color) ? `
          <div class="item-details-grid">
            ${item.dimensions ? `<span class="detail-item">📐 <strong>Misura:</strong> ${escapeHtml(item.dimensions)}</span>` : ''}
            ${item.color ? `<span class="detail-item">🎨 <strong>Colore:</strong> <span class="color-dot" style="background-color:${getColorStyle(item.color)}"></span> ${escapeHtml(item.color)}</span>` : ''}
          </div>
        ` : ''}

        ${item.notes ? `
          <div class="item-notes">
            📝 ${escapeHtml(item.notes)}
          </div>
        ` : ''}

        <div class="item-footer">
          ${item.link ? `
            <a href="${escapeHtml(item.link)}" target="_blank" rel="noopener noreferrer" class="item-link-btn">
              🔗 Scheda Negozio
            </a>
          ` : '<span></span>'}

          <div class="item-actions-btns">
            <button class="btn-card-action" data-action="edit" title="Modifica materiale">✏️</button>
            <button class="btn-card-action btn-delete" data-action="delete" title="Elimina materiale">🗑️</button>
          </div>
        </div>
      </article>
    `;
  }

  function renderMaterialsList() {
    updateResetButtonsVisibility();
    const allMat = getMaterialItems();
    const filtered = getFilteredMaterials();
    renderMaterialsSubmetrics(filtered);

    const filteredTotal = filtered.reduce((s, it) => s + (Number(it.price) || 0) * (Number(it.quantity) || 1), 0);
    const pendingInList = filtered.filter(it => it.status !== 'bought').length;
    renderFilterFeedback(
      'mat',
      getActiveMaterialsFiltersList(),
      `Mostrati ${filtered.length} di ${allMat.length} materiali (${pendingInList} da comprare) · Totale: ${formatCurrency(filteredTotal)}`
    );

    // Ordinamento Materiali
    const pOrder = { alta: 3, media: 2, bassa: 1 };
    filtered.sort((a, b) => {
      const priceA = (Number(a.price) || 0) * (Number(a.quantity) || 1);
      const priceB = (Number(b.price) || 0) * (Number(b.quantity) || 1);

      if (currentSort === 'pending-first') {
        const aDone = a.status === 'bought' ? 1 : 0;
        const bDone = b.status === 'bought' ? 1 : 0;
        if (aDone !== bDone) return aDone - bDone;
        const diff = (pOrder[(b.priority || '').toLowerCase()] || 2) - (pOrder[(a.priority || '').toLowerCase()] || 2);
        return diff !== 0 ? diff : priceB - priceA;
      }
      if (currentSort === 'priority-desc') {
        const diff = (pOrder[(b.priority || '').toLowerCase()] || 2) - (pOrder[(a.priority || '').toLowerCase()] || 2);
        if (diff !== 0) return diff;
        return priceB - priceA;
      }
      if (currentSort === 'price-asc') return priceA - priceB;
      if (currentSort === 'price-desc') return priceB - priceA;
      if (currentSort === 'store-asc') return (a.store || '').localeCompare(b.store || '', 'it');
      if (currentSort === 'room-asc') return (a.room || '').localeCompare(b.room || '', 'it');
      if (currentSort === 'date-desc') return new Date(b.updatedAt || 0) - new Date(a.updatedAt || 0);
      if (currentSort === 'name-asc') return a.name.localeCompare(b.name, 'it');
      return 0;
    });

    if (filtered.length === 0) {
      elements.itemsContainer.innerHTML = `
        <div class="empty-state">
          <div class="empty-state-icon">🛋️</div>
          <h3 class="empty-state-title">Nessun materiale trovato</h3>
          <p class="empty-state-desc">Nessun articolo corrisponde ai filtri attuali. Prova ad azzerare i filtri o aggiungine uno nuovo!</p>
          <button class="btn btn-primary" id="btn-empty-add-mat">+ Aggiungi Materiale</button>
        </div>
      `;
      const btn = document.getElementById('btn-empty-add-mat');
      if (btn) btn.addEventListener('click', openAddMaterialModal);
      return;
    }

    if (matViewMode === 'list') {
      elements.itemsContainer.innerHTML = `<div class="cards-grid">${filtered.map(renderMaterialCard).join('')}</div>`;
      return;
    }

    const groups = new Map();
    filtered.forEach(item => {
      let gKey = '';
      if (matViewMode === 'store') gKey = canonStoreName(item.store) || '— Senza negozio';
      else if (matViewMode === 'room') gKey = getRoomLabel(item.room);
      else if (matViewMode === 'payment') {
        gKey = item.paymentStatus === 'financed' ? '💳 Finanziati' : (item.paymentStatus === 'paid_cash' ? '💵 Pagati Cash' : '⏳ Da Pagare Cash');
      }
      if (!groups.has(gKey)) groups.set(gKey, []);
      groups.get(gKey).push(item);
    });

    const sortedGroups = Array.from(groups.entries()).sort((a, b) => {
      const sumA = a[1].reduce((s, x) => s + (Number(x.price) || 0) * (Number(x.quantity) || 1), 0);
      const sumB = b[1].reduce((s, x) => s + (Number(x.price) || 0) * (Number(x.quantity) || 1), 0);
      return sumB - sumA;
    });

    elements.itemsContainer.innerHTML = sortedGroups.map(([gName, list]) => {
      const gSum = list.reduce((s, x) => s + (Number(x.price) || 0) * (Number(x.quantity) || 1), 0);
      const icon = matViewMode === 'store' ? '🏪 ' : '';
      return `
        <section class="group-section">
          <div class="group-header">
            <span class="group-header-title">${icon}${escapeHtml(gName)}</span>
            <div class="group-header-meta">
              <span>${list.length} articoli</span>
              <span class="group-header-total">${formatCurrency(gSum)}</span>
            </div>
          </div>
          <div class="cards-grid">${list.map(renderMaterialCard).join('')}</div>
        </section>
      `;
    }).join('');
  }

  // --- RENDER LISTA LAVORI ---
  function getFilteredWorks() {
    return works.filter(w => {
      if (currentWorksStatus !== 'all' && w.status !== currentWorksStatus) return false;

      const concordato = Number(w.totalPrice) || 0;
      const pagato = Number(w.paidAmount) || 0;
      const dovuto = Math.max(0, concordato - pagato);

      if (currentWorksDue === 'with_due' && dovuto <= 0) return false;
      if (currentWorksDue === 'with_paid' && pagato <= 0) return false;
      if (currentWorksDue === 'fully_paid' && dovuto > 0) return false;
      if (currentWorksDue === 'zero_paid' && pagato > 0) return false;

      if (currentWorksWorker !== 'all') {
        const wk = (w.worker || '').trim();
        if (currentWorksWorker === '__none__') {
          if (wk) return false;
        } else if (wk.toLowerCase() !== currentWorksWorker.toLowerCase()) {
          return false;
        }
      }

      if (currentWorksPriceRange !== 'all') {
        if (currentWorksPriceRange === '0-100' && concordato > 100) return false;
        if (currentWorksPriceRange === '100-300' && (concordato <= 100 || concordato > 300)) return false;
        if (currentWorksPriceRange === '300+' && concordato <= 300) return false;
      }

      if (currentWorksSearchQuery) {
        if (!matchesSearchTokens([w.title, w.worker, w.notes], currentWorksSearchQuery)) return false;
      }
      return true;
    });
  }

  function renderWorkCard(work) {
    const concordato = Number(work.totalPrice) || 0;
    const pagato = Number(work.paidAmount) || 0;
    const dovuto = Math.max(0, concordato - pagato);
    const isCompleted = work.status === 'completed';
    const isFullyPaid = dovuto === 0 && concordato > 0;

    let statusBadge = '';
    if (work.status === 'completed') {
      statusBadge = '<span class="tag-badge" style="background:#ECFDF5; color:#065F46;">✅ Terminato</span>';
    } else if (work.status === 'in_progress') {
      statusBadge = '<span class="tag-badge" style="background:#EFF6FF; color:#1D4ED8;">🔄 In corso</span>';
    } else {
      statusBadge = '<span class="tag-badge" style="background:#FFFBEB; color:#92400E;">⏳ Da iniziare</span>';
    }

    return `
      <article class="work-card ${isCompleted ? 'is-completed' : ''}" data-id="${work.id}">
        <div class="work-header">
          <div class="work-title-wrap">
            <span class="work-title-text">${escapeHtml(work.title)}</span>
            <div class="item-tags-row">
              ${work.worker ? `<span class="tag-badge tag-store">👷‍♂️ ${escapeHtml(work.worker)}</span>` : ''}
              ${statusBadge}
              ${isFullyPaid ? '<span class="tag-badge tag-payment-paid">💰 Saldato al 100%</span>' : ''}
            </div>
          </div>
        </div>

        <div class="work-accounting-strip">
          <div class="work-acc-col">
            <span class="work-acc-label">Concordato</span>
            <span class="work-acc-val">${formatCurrency(concordato)}</span>
          </div>
          <div class="work-acc-col">
            <span class="work-acc-label">Già Pagato</span>
            <span class="work-acc-val val-paid">${formatCurrency(pagato)}</span>
          </div>
          <div class="work-acc-col">
            <span class="work-acc-label">Residuo Dovuto</span>
            <span class="work-acc-val val-due">${formatCurrency(dovuto)}</span>
          </div>
        </div>

        ${work.notes ? `
          <div class="item-notes">
            📝 ${escapeHtml(work.notes)}
          </div>
        ` : ''}

        <div class="item-footer">
          ${dovuto > 0 ? `
            <button class="btn btn-secondary" style="font-size:0.8rem; padding: 6px 12px;" data-action="quick-pay">
              💵 Registra Acconto / Salda
            </button>
          ` : '<span style="font-size:0.8rem; color:var(--success); font-weight:600;">✅ Completamente saldato</span>'}

          <div class="item-actions-btns">
            <button class="btn-card-action" data-action="edit-work" title="Modifica lavoro">✏️</button>
            <button class="btn-card-action btn-delete" data-action="delete-work" title="Elimina lavoro">🗑️</button>
          </div>
        </div>
      </article>
    `;
  }

  function renderWorksList() {
    updateResetButtonsVisibility();
    const filtered = getFilteredWorks();
    renderWorksSubmetrics(filtered);

    const sumConc = filtered.reduce((s, w) => s + (Number(w.totalPrice) || 0), 0);
    const sumDue = filtered.reduce((s, w) => s + Math.max(0, (Number(w.totalPrice) || 0) - (Number(w.paidAmount) || 0)), 0);
    renderFilterFeedback(
      'works',
      getActiveWorksFiltersList(),
      `Mostrati ${filtered.length} di ${works.length} lavori · Concordato: ${formatCurrency(sumConc)} · Residuo: ${formatCurrency(sumDue)}`
    );

    filtered.sort((a, b) => {
      const concA = Number(a.totalPrice) || 0;
      const concB = Number(b.totalPrice) || 0;
      const dovutoA = Math.max(0, concA - (Number(a.paidAmount) || 0));
      const dovutoB = Math.max(0, concB - (Number(b.paidAmount) || 0));

      if (currentWorksSort === 'due-desc') return dovutoB - dovutoA || concB - concA;
      if (currentWorksSort === 'price-desc') return concB - concA;
      if (currentWorksSort === 'price-asc') return concA - concB;
      if (currentWorksSort === 'status') {
        const sOrder = { in_progress: 1, pending: 2, completed: 3 };
        return (sOrder[a.status] || 2) - (sOrder[b.status] || 2);
      }
      if (currentWorksSort === 'worker-asc') return (a.worker || '').localeCompare(b.worker || '', 'it');
      if (currentWorksSort === 'date-desc') return new Date(b.updatedAt || 0) - new Date(a.updatedAt || 0);
      if (currentWorksSort === 'title-asc') return (a.title || '').localeCompare(b.title || '', 'it');
      return 0;
    });

    if (filtered.length === 0) {
      elements.worksContainer.innerHTML = `
        <div class="empty-state">
          <div class="empty-state-icon">🔨</div>
          <h3 class="empty-state-title">Nessun lavoro trovato</h3>
          <p class="empty-state-desc">Nessun intervento corrisponde ai filtri attuali oppure aggiungine uno nuovo!</p>
          <button class="btn btn-primary" id="btn-empty-add-work">+ Aggiungi Lavoro</button>
        </div>
      `;
      const btn = document.getElementById('btn-empty-add-work');
      if (btn) btn.addEventListener('click', openAddWorkModal);
      return;
    }

    if (worksViewMode === 'list') {
      elements.worksContainer.innerHTML = `<div class="cards-grid">${filtered.map(renderWorkCard).join('')}</div>`;
      return;
    }

    const groups = new Map();
    filtered.forEach(w => {
      let gKey = '';
      if (worksViewMode === 'worker') gKey = (w.worker || '').trim() || '— Senza professionista';
      else if (worksViewMode === 'status') {
        gKey = w.status === 'completed' ? '✅ Terminati' : (w.status === 'in_progress' ? '🔄 In corso' : '⏳ Da iniziare');
      }
      if (!groups.has(gKey)) groups.set(gKey, []);
      groups.get(gKey).push(w);
    });

    const sortedGroups = Array.from(groups.entries()).sort((a, b) => {
      const sumA = a[1].reduce((s, x) => s + (Number(x.totalPrice) || 0), 0);
      const sumB = b[1].reduce((s, x) => s + (Number(x.totalPrice) || 0), 0);
      return sumB - sumA;
    });

    elements.worksContainer.innerHTML = sortedGroups.map(([gName, list]) => {
      const gConc = list.reduce((s, x) => s + (Number(x.totalPrice) || 0), 0);
      const gDue = list.reduce((s, x) => s + Math.max(0, (Number(x.totalPrice) || 0) - (Number(x.paidAmount) || 0)), 0);
      const icon = worksViewMode === 'worker' ? '👷‍♂️ ' : '';
      return `
        <section class="group-section">
          <div class="group-header">
            <span class="group-header-title">${icon}${escapeHtml(gName)}</span>
            <div class="group-header-meta">
              <span>${list.length} lavori</span>
              <span class="group-header-total">${formatCurrency(gConc)} (Res. ${formatCurrency(gDue)})</span>
            </div>
          </div>
          <div class="cards-grid">${list.map(renderWorkCard).join('')}</div>
        </section>
      `;
    }).join('');
  }

  // --- RENDER LISTA SPESE COMPRAVENDITA ---
  function getFilteredPurchaseItems() {
    return getPurchaseItems().filter(item => {
      if (currentPurchaseStore !== 'all') {
        if ((item.store || '').trim().toLowerCase() !== currentPurchaseStore.toLowerCase()) return false;
      }
      if (currentPurchasePayment !== 'all') {
        if ((item.paymentStatus || 'to_pay') !== currentPurchasePayment) return false;
      }
      if (currentPurchaseStatus !== 'all') {
        if ((item.status || 'pending') !== currentPurchaseStatus) return false;
      }
      if (currentPurchaseSearchQuery) {
        if (!matchesSearchTokens([item.name, item.store, item.notes], currentPurchaseSearchQuery)) return false;
      }
      return true;
    });
  }

  function renderPurchaseCard(item) {
    const isBought = item.status === 'bought';
    const isEvaluating = item.status === 'evaluating';
    const unitPrice = Number(item.price) || 0;
    const quantity = Number(item.quantity) || 1;
    const totalPrice = unitPrice * quantity;
    const displayTitle = String(item.name || '').replace(/^Spese compravendita\s*-\s*/i, '');

    let paymentBadge = '';
    if (item.paymentStatus === 'financed') {
      paymentBadge = `<span class="tag-badge tag-payment-financed">💳 Finanziato</span>`;
    } else if (item.paymentStatus === 'paid_cash') {
      paymentBadge = '<span class="tag-badge tag-payment-paid">💵 Pagato</span>';
    } else {
      paymentBadge = '<span class="tag-badge tag-payment-topay">⏳ Da Saldare</span>';
    }

    return `
      <article class="item-card ${isBought ? 'is-bought' : ''} ${isEvaluating ? 'is-evaluating' : ''}" data-id="${item.id}">
        <div class="item-header">
          <div class="item-main-info">
            <button class="btn-checkbox" data-action="toggle-purchase-bought" title="${isBought ? 'Segna come in sospeso' : 'Segna come pagata / registrata'}">
              ${isBought ? '✓' : ''}
            </button>
            <div class="item-title-wrap">
              <span class="item-title-text">${escapeHtml(displayTitle || item.name)}</span>
              <div class="item-tags-row">
                <span class="tag-badge tag-room-compravendita">🏛️ Compravendita</span>
                ${item.store ? `<span class="tag-badge tag-store">🏢 ${escapeHtml(item.store)}</span>` : ''}
                ${paymentBadge}
                ${isBought ? '<span class="tag-badge tag-payment-paid">✅ Registrata</span>' : ''}
                ${isEvaluating ? '<span class="tag-badge" style="background:#E0E7FF;color:#3730A3;">🤔 In verifica</span>' : ''}
              </div>
            </div>
          </div>

          <div class="item-price-box">
            <div class="item-price-main">${formatCurrency(totalPrice)}</div>
            ${quantity > 1 ? `<div class="item-quantity-text">${quantity} × ${formatCurrency(unitPrice)}</div>` : ''}
          </div>
        </div>

        ${item.notes ? `
          <div class="item-notes">
            📝 ${escapeHtml(item.notes)}
          </div>
        ` : ''}

        <div class="item-footer">
          ${item.link ? `
            <a href="${escapeHtml(item.link)}" target="_blank" rel="noopener noreferrer" class="item-link-btn">
              🔗 Documento / Link
            </a>
          ` : '<span></span>'}

          <div class="item-actions-btns">
            <button class="btn-card-action" data-action="edit-purchase" title="Modifica spesa">✏️</button>
            <button class="btn-card-action btn-delete" data-action="delete-purchase" title="Elimina spesa">🗑️</button>
          </div>
        </div>
      </article>
    `;
  }

  function renderPurchaseList() {
    updateResetButtonsVisibility();
    const allPurchase = getPurchaseItems();
    const filtered = getFilteredPurchaseItems();
    renderPurchaseSubmetrics(filtered);

    const purTotal = filtered.reduce((s, it) => s + (Number(it.price) || 0) * (Number(it.quantity) || 1), 0);
    renderFilterFeedback(
      'purchase',
      getActivePurchaseFiltersList(),
      `Mostrate ${filtered.length} di ${allPurchase.length} voci · Totale: ${formatCurrency(purTotal)}`
    );

    filtered.sort((a, b) => {
      const priceA = (Number(a.price) || 0) * (Number(a.quantity) || 1);
      const priceB = (Number(b.price) || 0) * (Number(b.quantity) || 1);
      if (currentPurchaseSort === 'price-desc') return priceB - priceA;
      if (currentPurchaseSort === 'price-asc') return priceA - priceB;
      if (currentPurchaseSort === 'store-asc') return (a.store || '').localeCompare(b.store || '', 'it');
      if (currentPurchaseSort === 'date-desc') return new Date(b.updatedAt || 0) - new Date(a.updatedAt || 0);
      if (currentPurchaseSort === 'name-asc') return (a.name || '').localeCompare(b.name || '', 'it');
      return 0;
    });

    if (!elements.purchaseContainer) return;

    if (filtered.length === 0) {
      elements.purchaseContainer.innerHTML = `
        <div class="empty-state">
          <div class="empty-state-icon">🏛️</div>
          <h3 class="empty-state-title">Nessuna spesa compravendita trovata</h3>
          <p class="empty-state-desc">Aggiungi imposte (ITP, AJD), notaio, registro, agenzia, gestoria o perizia!</p>
          <button class="btn btn-primary" id="btn-empty-add-purchase">+ Aggiungi Spesa Compravendita</button>
        </div>
      `;
      const btn = document.getElementById('btn-empty-add-purchase');
      if (btn) btn.addEventListener('click', openAddPurchaseModal);
      return;
    }

    if (purchaseViewMode === 'list') {
      elements.purchaseContainer.innerHTML = `<div class="cards-grid">${filtered.map(renderPurchaseCard).join('')}</div>`;
      return;
    }

    const groups = new Map();
    filtered.forEach(it => {
      let gKey = '';
      if (purchaseViewMode === 'store') gKey = (it.store || '').trim() || '— Altro ente';
      else if (purchaseViewMode === 'payment') {
        gKey = it.paymentStatus === 'financed' ? '💳 Finanziate' : (it.paymentStatus === 'paid_cash' ? '💵 Già Pagate' : '⏳ Da Saldare');
      }
      if (!groups.has(gKey)) groups.set(gKey, []);
      groups.get(gKey).push(it);
    });

    const sortedGroups = Array.from(groups.entries()).sort((a, b) => {
      const sumA = a[1].reduce((s, x) => s + (Number(x.price) || 0) * (Number(x.quantity) || 1), 0);
      const sumB = b[1].reduce((s, x) => s + (Number(x.price) || 0) * (Number(x.quantity) || 1), 0);
      return sumB - sumA;
    });

    elements.purchaseContainer.innerHTML = sortedGroups.map(([gName, list]) => {
      const gSum = list.reduce((s, x) => s + (Number(x.price) || 0) * (Number(x.quantity) || 1), 0);
      const icon = purchaseViewMode === 'store' ? '🏢 ' : '';
      return `
        <section class="group-section">
          <div class="group-header">
            <span class="group-header-title">${icon}${escapeHtml(gName)}</span>
            <div class="group-header-meta">
              <span>${list.length} voci</span>
              <span class="group-header-total">${formatCurrency(gSum)}</span>
            </div>
          </div>
          <div class="cards-grid">${list.map(renderPurchaseCard).join('')}</div>
        </section>
      `;
    }).join('');
  }

  // --- RENDER LISTA FINANZIAMENTI ---
  function renderFinancingsList() {
    if (financings.length === 0) {
      elements.financingsContainer.innerHTML = `
        <div class="empty-state">
          <div class="empty-state-icon">💳</div>
          <h3 class="empty-state-title">Nessun finanziamento creato</h3>
          <p class="empty-state-desc">Crea un piano di rateizzazione (es. Findomestic IKEA, Santander, Brico Depôt Tasso 0) per calcolare la rata mensile e associare gli oggetti!</p>
          <button class="btn btn-purple" id="btn-empty-add-fin">+ Crea Nuovo Finanziamento</button>
        </div>
      `;
      const btn = document.getElementById('btn-empty-add-fin');
      if (btn) btn.addEventListener('click', openAddFinancingModal);
      return;
    }

    let html = '<div class="cards-grid">';
    financings.forEach(fin => {
      const calc = calcFinancing(fin);
      const cap = calc.capital;
      const rateCount = calc.rateCount;
      const monthly = calc.monthly;
      const totalWithInt = calc.total;
      const interests = Math.max(0, totalWithInt - cap);

      const linkedItems = calc.linked.slice().sort((a, b) =>
        ((Number(b.price) || 0) * (Number(b.quantity) || 1)) - ((Number(a.price) || 0) * (Number(a.quantity) || 1))
      );
      const linkedSum = calc.linkedSum;
      const isExpanded = expandedFinancingIds.has(fin.id);
      const previewItems = (linkedItems.length > 6 && !isExpanded) ? linkedItems.slice(0, 6) : linkedItems;

      html += `
        <article class="financing-card" data-id="${fin.id}">
          <div class="fin-header">
            <div>
              <h3 class="fin-title">💳 ${escapeHtml(fin.name)}</h3>
              <span style="font-size: 0.75rem; color: #7E22CE;">
                ${fin.interestType === 'zero' ? 'Tasso 0% (Senza Interessi)' : (fin.interestType === 'percent' ? `TAN / Interessi: ${fin.interestValue}%` : `Costo fisso: ${formatCurrency(fin.interestValue)}`)}
                ${fin.startDate ? ` • Inizio: ${escapeHtml(fin.startDate)}` : ''}
              </span>
            </div>
          </div>

          <div class="fin-stats-strip">
            <div class="fin-stat-col">
              <span class="fin-stat-label">Capitale</span>
              <span class="fin-stat-val">${formatCurrency(cap)}</span>
              <span style="font-size:0.68rem; color:#7E22CE;">${calc.auto ? '🔄 automatico' : '✍️ manuale'}</span>
            </div>
            <div class="fin-stat-col">
              <span class="fin-stat-label">Rata Mensile</span>
              <span class="fin-stat-val" style="color:#581C87; font-size:1.15rem;">${formatCurrency(monthly)} / m</span>
              <span style="font-size:0.68rem; color:#7E22CE;">${rateCount} rate</span>
            </div>
            <div class="fin-stat-col">
              <span class="fin-stat-label">Tot. con Interessi</span>
              <span class="fin-stat-val">${formatCurrency(totalWithInt)}</span>
              ${interests > 0 ? `<span style="font-size:0.68rem; color:var(--danger);">(+${formatCurrency(interests)})</span>` : ''}
            </div>
          </div>

          <div class="fin-items-preview">
            <div class="fin-items-header">
              📦 Oggetti Inclusi (${linkedItems.length} - Tot. ${formatCurrency(linkedSum)}):
            </div>
            <div class="fin-items-list">
              ${previewItems.length > 0 ? previewItems.map(it => `
                <span class="fin-item-pill">
                  ${escapeHtml(it.name)} (${formatCurrency((it.price || 0) * (it.quantity || 1))})
                </span>
              `).join('') : '<span style="color:var(--text-muted); font-size:0.75rem;">Nessun articolo associato ancora. Modifica un materiale e assegnalo a questo finanziamento!</span>'}
            </div>
            ${linkedItems.length > 6 ? `
              <button type="button" class="fin-toggle-items" data-action="toggle-fin-items">
                ${isExpanded ? '▲ Riduci elenco' : `▼ Mostra tutti i ${linkedItems.length} articoli`}
              </button>
            ` : ''}
          </div>

          ${fin.notes ? `
            <div class="item-notes">
              📝 ${escapeHtml(fin.notes)}
            </div>
          ` : ''}

          <div class="item-footer">
            <span style="font-size:0.75rem; color:var(--text-muted);">
              ${rateCount} mensilità da ${formatCurrency(monthly)}
            </span>
            <div class="item-actions-btns">
              <button class="btn-card-action" data-action="edit-fin" title="Modifica piano">✏️</button>
              <button class="btn-card-action btn-delete" data-action="delete-fin" title="Elimina piano">🗑️</button>
            </div>
          </div>
        </article>
      `;
    });
    html += '</div>';

    elements.financingsContainer.innerHTML = html;
  }

  // --- MODALI & CONTROLLI ---
  function openModal(modal) {
    isAnyModalOpen = true;
    modal.classList.add('is-open');
    document.body.style.overflow = 'hidden';
  }

  function closeModal(modal) {
    modal.classList.remove('is-open');
    document.body.style.overflow = '';
    isAnyModalOpen = false;
  }

  function openSettingsModal() {
    const matCount = getMaterialItems().length;
    if (elements.settingsCountMat) elements.settingsCountMat.textContent = matCount;
    if (elements.settingsCountWorks) elements.settingsCountWorks.textContent = works.length;
    openModal(elements.modalSettings);
  }

  async function resetAllAppData() {
    const totalCount = items.length + works.length + financings.length;
    if (totalCount === 0) {
      showToast('Nessun dato presente nell\'app da cancellare.');
      return;
    }

    // 1. Prima verifica di consenso
    const firstConfirm = confirm(
      "⚠️ PRIMA VERIFICA DI SICUREZZA:\n\n" +
      "Sei sicuro di voler CANCELLARE TUTTI i dati attualmente inseriti nell'app?\n\n" +
      "Verranno eliminati:\n" +
      `• Materiali / arredi: ${getMaterialItems().length}\n` +
      `• Spese compravendita: ${getPurchaseItems().length}\n` +
      `• Lavori / manodopera: ${works.length}\n` +
      `• Piani di finanziamento: ${financings.length}\n\n` +
      "Questa operazione permetterà di inserire o riorganizzare i dati da zero senza conflitti."
    );
    if (!firstConfirm) return;

    // 2. Seconda verifica di consenso (doppia verifica)
    const secondConfirm = confirm(
      "🚨 SECONDA E ULTIMA VERIFICA:\n\n" +
      "Confermi DEFINITIVAMENTE l'eliminazione totale di tutti i dati?\n\n" +
      "Tutti gli elementi verranno rimossi da questo dispositivo, dal foglio Google Sheet online e da tutti i dispositivi sincronizzati (cellulare, tablet, computer).\n\n" +
      "Premi OK per cancellare tutto adesso."
    );
    if (!secondConfirm) return;

    closeModal(elements.modalSettings);
    showToast('⏳ Cancellazione in corso sul Google Sheet...');
    updateSyncBadge('syncing', 'Cancellazione dati in corso...');

    // Salva tutti gli ID correnti nei tombstones per notificare tutti i dispositivi
    items.forEach(it => { if (it && it.id) tombstones.add(it.id); });
    works.forEach(w => { if (w && w.id) tombstones.add(w.id); });
    financings.forEach(f => { if (f && f.id) tombstones.add(f.id); });

    // Svuota gli array
    items = [];
    works = [];
    financings = [];
    dirtyIds.clear();
    undeleteQueue.clear();
    saveUndeleteQueue();

    // Aggiorna lo stato locale e l'interfaccia
    changeCounter++;
    setDirty(true);
    saveLocalStateOnly();
    renderAll();

    // Sincronizzazione immediata al Google Sheet
    try {
      const payload = {
        action: 'sync_all',
        deletedIds: Array.from(tombstones),
        undeleteIds: [],
        items: [],
        works: [],
        financings: []
      };

      const res = await fetch(DEFAULT_SYNC_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify(payload)
      });

      let data = null;
      try { data = await res.json(); } catch (e) { data = null; }

      if (data && data.status === 'success') {
        setDirty(false);
        updateSyncBadge('online', `Dati azzerati alle ${timeLabel()}`);
        showToast('🗑️ Tutti i dati sono stati cancellati con successo!');
      } else {
        updateSyncBadge('online', `Dati azzerati alle ${timeLabel()}`);
        showToast('🗑️ Dati cancellati localmente e inviati al foglio!');
      }
    } catch (err) {
      console.warn('Errore cancellazione cloud:', err);
      updateSyncBadge('offline', 'Dati cancellati localmente, in attesa di rete');
      showToast('⚠️ Dati azzerati localmente; sincronizzazione completata al ritorno della rete');
    }
  }

  async function resetMaterialsOnly() {
    const matItems = getMaterialItems();
    if (matItems.length === 0) {
      showToast('Nessun materiale presente da cancellare.');
      return;
    }

    const firstConfirm = confirm(
      `⚠️ PRIMA VERIFICA DI SICUREZZA:\n\n` +
      `Sei sicuro di voler cancellare TUTTI i ${matItems.length} materiali/arredi inseriti? (Le spese compravendita resteranno intatte)`
    );
    if (!firstConfirm) return;

    const secondConfirm = confirm(
      `🚨 SECONDA VERIFICA:\n\n` +
      `Confermi DEFINITIVAMENTE di voler eliminare tutti i materiali sia dall'app che dal Google Sheet?`
    );
    if (!secondConfirm) return;

    matItems.forEach(it => {
      if (it && it.id) {
        tombstones.add(it.id);
        dirtyIds.delete(it.id);
      }
    });
    items = items.filter(it => isPurchaseCostItem(it));
    closeModal(elements.modalSettings);
    onDataChangedByUser();
    showToast('🗑️ Tutti i materiali sono stati eliminati');
  }

  async function resetWorksOnly() {
    if (works.length === 0) {
      showToast('Nessun lavoro presente da cancellare.');
      return;
    }

    const firstConfirm = confirm(
      `⚠️ PRIMA VERIFICA DI SICUREZZA:\n\n` +
      `Sei sicuro di voler cancellare TUTTI i ${works.length} lavori/manodopera inseriti?`
    );
    if (!firstConfirm) return;

    const secondConfirm = confirm(
      `🚨 SECONDA VERIFICA:\n\n` +
      `Confermi DEFINITIVAMENTE di voler eliminare tutti i lavori sia dall'app che dal Google Sheet?`
    );
    if (!secondConfirm) return;

    works.forEach(w => {
      if (w && w.id) {
        tombstones.add(w.id);
        dirtyIds.delete(w.id);
      }
    });
    works = [];
    closeModal(elements.modalSettings);
    onDataChangedByUser();
    showToast('🗑️ Tutti i lavori sono stati eliminati');
  }

  function openAddPurchaseModal() {
    if (!elements.modalPurchase) return;
    elements.modalPurchaseTitle.textContent = 'Aggiungi Spesa Compravendita';
    elements.purchaseIdInput.value = '';
    elements.formPurchase.reset();
    elements.purchaseQuantityInput.value = '1';
    elements.purchasePaymentStatusSelect.value = 'paid_cash';
    elements.purchaseStatusSelect.value = 'bought';
    openModal(elements.modalPurchase);
    setTimeout(() => elements.purchaseNameInput.focus(), 150);
  }

  function openEditPurchaseModal(item) {
    if (!elements.modalPurchase) return;
    elements.modalPurchaseTitle.textContent = 'Modifica Spesa Compravendita';
    elements.purchaseIdInput.value = item.id;
    elements.purchaseNameInput.value = item.name || '';
    elements.purchaseStoreInput.value = item.store || '';
    elements.purchasePriceInput.value = item.price || '';
    elements.purchaseQuantityInput.value = item.quantity || 1;
    elements.purchasePaymentStatusSelect.value = item.paymentStatus || 'paid_cash';
    elements.purchaseStatusSelect.value = item.status || 'bought';
    elements.purchaseLinkInput.value = item.link || '';
    elements.purchaseNotesInput.value = item.notes || '';
    openModal(elements.modalPurchase);
  }

  function openAddMaterialModal() {
    elements.modalItemTitle.textContent = 'Aggiungi Materiale / Arredo';
    elements.itemIdInput.value = '';
    elements.formItem.reset();
    elements.itemQuantityInput.value = '1';
    elements.itemPrioritySelect.value = 'Media';
    elements.itemStatusSelect.value = 'pending';
    elements.itemPaymentStatusSelect.value = 'to_pay';
    populateFinancingDropdown('');
    togglePaymentFinancingSection();
    openModal(elements.modalItem);
    setTimeout(() => elements.itemNameInput.focus(), 150);
  }

  function openEditMaterialModal(item) {
    elements.modalItemTitle.textContent = 'Modifica Materiale';
    elements.itemIdInput.value = item.id;
    elements.itemNameInput.value = item.name || '';
    elements.itemRoomSelect.value = item.room || 'salone';
    elements.itemStoreInput.value = item.store || '';
    elements.itemPriceInput.value = item.price || '';
    elements.itemQuantityInput.value = item.quantity || 1;
    elements.itemPaymentStatusSelect.value = item.paymentStatus || 'to_pay';
    populateFinancingDropdown(item.financingId || '');
    elements.itemDimensionsInput.value = item.dimensions || '';
    elements.itemColorInput.value = item.color || '';
    elements.itemPrioritySelect.value = item.priority || 'Media';
    elements.itemStatusSelect.value = item.status || 'pending';
    elements.itemLinkInput.value = item.link || '';
    elements.itemNotesInput.value = item.notes || '';
    togglePaymentFinancingSection();
    openModal(elements.modalItem);
  }

  function togglePaymentFinancingSection() {
    const isFin = elements.itemPaymentStatusSelect.value === 'financed';
    elements.groupSelectFinancing.style.display = isFin ? 'flex' : 'none';
  }

  function populateFinancingDropdown(selectedFinId) {
    let options = '<option value="">-- Seleziona Finanziamento --</option>';
    financings.forEach(f => {
      const isSel = f.id === selectedFinId ? 'selected' : '';
      options += `<option value="${f.id}" ${isSel}>${escapeHtml(f.name)} (${calcFinancing(f).rateCount} rate da ${formatCurrency(calcFinancing(f).monthly)}/m)</option>`;
    });
    options += '<option value="__create_new__">➕ Crea Nuovo Finanziamento...</option>';
    elements.itemFinancingSelect.innerHTML = options;
  }

  function openAddWorkModal() {
    elements.modalWorkTitle.textContent = 'Aggiungi Lavoro / Manodopera';
    elements.workIdInput.value = '';
    elements.formWork.reset();
    elements.workPaidAmountInput.value = '0';
    updateLiveWorkDue();
    openModal(elements.modalWork);
    setTimeout(() => elements.workTitleInput.focus(), 150);
  }

  function openEditWorkModal(work) {
    elements.modalWorkTitle.textContent = 'Modifica Lavoro / Manodopera';
    elements.workIdInput.value = work.id;
    elements.workTitleInput.value = work.title || '';
    elements.workWorkerInput.value = work.worker || '';
    elements.workTotalPriceInput.value = work.totalPrice || '';
    elements.workPaidAmountInput.value = work.paidAmount || '0';
    elements.workStatusSelect.value = work.status || 'pending';
    elements.workNotesInput.value = work.notes || '';
    updateLiveWorkDue();
    openModal(elements.modalWork);
  }

  function updateLiveWorkDue() {
    const conc = parsePrice(elements.workTotalPriceInput.value);
    const pag = parsePrice(elements.workPaidAmountInput.value);
    elements.workLiveDue.textContent = formatCurrency(Math.max(0, conc - pag));
  }

  // Imposta il campo "Capitale" in base alla casella "Automatico"
  function applyFinAmountMode(fin, previewSum) {
    const auto = elements.finAutoCapital.checked;
    const el = elements.finAmountInput;
    if (auto) {
      const calc = fin ? calcFinancing(Object.assign({}, fin, { autoCapital: true })) : null;
      const sum = fin ? calc.linkedSum : (Number(previewSum) || 0);
      el.value = String(round2(sum));
      el.readOnly = true;
      el.style.background = '#F1F5F9';
      elements.finAmountHint.textContent = fin
        ? `Somma di ${calc.linked.length} articoli collegati. Si aggiorna da sola quando aggiungi o togli articoli.`
        : (sum > 0 ? "Include l'articolo che stai inserendo. Si aggiornerà da sola con gli articoli collegati."
                   : 'Si calcolerà da sola quando collegherai degli articoli a questo finanziamento.');
    } else {
      el.readOnly = false;
      el.style.background = '';
      elements.finAmountHint.textContent = 'Importo inserito a mano.';
    }
    updateLiveFinancingCalculation();
  }

  function openAddFinancingModal(previewSum) {
    elements.modalFinTitle.textContent = 'Nuovo Piano di Finanziamento';
    elements.finIdInput.value = '';
    elements.formFinancing.reset();
    elements.finInstallmentsSelect.value = '10';
    elements.finInterestTypeSelect.value = 'zero';
    elements.finInterestValInput.value = '0';
    elements.finAutoCapital.checked = true;
    toggleInterestInput();
    applyFinAmountMode(null, typeof previewSum === 'number' ? previewSum : 0);
    updateLiveFinancingCalculation();
    openModal(elements.modalFinancing);
    setTimeout(() => elements.finNameInput.focus(), 150);
  }

  function openEditFinancingModal(fin) {
    elements.modalFinTitle.textContent = 'Modifica Piano di Finanziamento';
    elements.finIdInput.value = fin.id;
    elements.finNameInput.value = fin.name || '';
    elements.finAutoCapital.checked = calcFinancing(fin).auto;
    elements.finAmountInput.value = fin.totalAmount || '';
    elements.finInstallmentsSelect.value = String(fin.installmentsCount || 10);
    elements.finInterestTypeSelect.value = fin.interestType || 'zero';
    elements.finInterestValInput.value = fin.interestValue || '0';
    elements.finStartDateInput.value = fin.startDate || '';
    elements.finNotesInput.value = fin.notes || '';
    toggleInterestInput();
    applyFinAmountMode(fin);
    updateLiveFinancingCalculation();
    openModal(elements.modalFinancing);
  }

  function toggleInterestInput() {
    const type = elements.finInterestTypeSelect.value;
    if (type === 'zero') {
      elements.groupFinInterestVal.style.display = 'none';
    } else {
      elements.groupFinInterestVal.style.display = 'flex';
      elements.lblFinInterestVal.textContent = type === 'percent' ? 'Interesse / TAN (%)' : 'Costo Fisso / Istruttoria (€)';
    }
  }

  function updateLiveFinancingCalculation() {
    const amount = parsePrice(elements.finAmountInput.value);
    const rateCount = parseInt(elements.finInstallmentsSelect.value, 10) || 10;
    const interestType = elements.finInterestTypeSelect.value;
    const interestVal = parsePrice(elements.finInterestValInput.value);

    let interests = 0;
    if (interestType === 'percent') interests = amount * (interestVal / 100);
    else if (interestType === 'fixed') interests = interestVal;

    const totalWithInterest = amount + interests;
    const monthly = rateCount > 0 ? (totalWithInterest / rateCount) : 0;

    elements.finPreviewMonthly.textContent = `${formatCurrency(monthly)} / mese`;
    elements.finPreviewInterests.textContent = formatCurrency(interests);
    elements.finPreviewTotal.textContent = formatCurrency(totalWithInterest);
  }

  function openQuickPayModal(work) {
    selectedWorkForPayment = work;
    const dovuto = Math.max(0, (work.totalPrice || 0) - (work.paidAmount || 0));
    elements.workPaySubtitle.textContent = `${work.title} - Residuo dovuto: ${formatCurrency(dovuto)}`;
    elements.workQuickPayAmount.value = dovuto;
    openModal(elements.modalWorkPayment);
  }

  // --- EVENT LISTENERS ---
  function setupEventListeners() {
    elements.tabMaterials.addEventListener('click', () => switchTab('materials'));
    elements.tabWorks.addEventListener('click', () => switchTab('works'));
    if (elements.tabPurchase) elements.tabPurchase.addEventListener('click', () => switchTab('purchase'));
    elements.tabFinancings.addEventListener('click', () => switchTab('financings'));
    elements.btnCreateFinTop.addEventListener('click', openAddFinancingModal);

    elements.fabAddMain.addEventListener('click', () => {
      if (currentTab === 'materials') openAddMaterialModal();
      else if (currentTab === 'works') openAddWorkModal();
      else if (currentTab === 'purchase') openAddPurchaseModal();
      else openAddFinancingModal();
    });

    elements.btnCloseItemModal.addEventListener('click', () => closeModal(elements.modalItem));
    elements.btnCancelItem.addEventListener('click', () => closeModal(elements.modalItem));
    elements.itemPaymentStatusSelect.addEventListener('change', togglePaymentFinancingSection);
    
    elements.itemFinancingSelect.addEventListener('change', () => {
      if (elements.itemFinancingSelect.value === '__create_new__') {
        const itemPrice = parsePrice(elements.itemPriceInput.value) * (parseInt(elements.itemQuantityInput.value, 10) || 1);
        openAddFinancingModal(itemPrice);
      }
    });

    elements.formItem.addEventListener('submit', (e) => {
      e.preventDefault();
      if (!elements.modalItem.classList.contains('is-open')) return;
      const id = elements.itemIdInput.value || 'item-' + Date.now() + '-' + Math.random().toString(36).substring(2, 6);
      const isExisting = items.some(it => it.id === id);

      const paymentStatus = elements.itemPaymentStatusSelect.value;
      let finId = '';
      let finName = '';

      if (paymentStatus === 'financed') {
        finId = elements.itemFinancingSelect.value;
        if (finId === '__create_new__') finId = '';
        const foundFin = financings.find(f => f.id === finId);
        if (foundFin) finName = foundFin.name;
      }

      const newItem = {
        id: id,
        name: elements.itemNameInput.value.trim(),
        room: elements.itemRoomSelect.value,
        store: elements.itemStoreInput.value.trim(),
        price: parsePrice(elements.itemPriceInput.value),
        quantity: parseInt(elements.itemQuantityInput.value, 10) || 1,
        paymentStatus: paymentStatus,
        financingId: finId,
        financingName: finName,
        dimensions: elements.itemDimensionsInput.value.trim(),
        color: elements.itemColorInput.value.trim(),
        priority: elements.itemPrioritySelect.value,
        status: elements.itemStatusSelect.value,
        link: elements.itemLinkInput.value.trim(),
        notes: elements.itemNotesInput.value.trim(),
        updatedAt: new Date().toISOString()
      };

      tombstones.delete(id);

      if (isExisting) {
        items = items.map(it => it.id === id ? newItem : it);
        showToast('✏️ Materiale aggiornato!');
      } else {
        items.unshift(newItem);
        showToast('✨ Materiale aggiunto!');
      }

      closeModal(elements.modalItem);
      onDataChangedByUser(id);
    });

    elements.itemsContainer.addEventListener('click', (e) => {
      const card = e.target.closest('.item-card');
      if (!card) return;
      const itemId = card.dataset.id;
      const item = items.find(it => it.id === itemId);
      if (!item) return;

      if (e.target.closest('[data-action="toggle-bought"]')) {
        item.status = item.status === 'bought' ? 'pending' : 'bought';
        item.updatedAt = new Date().toISOString();
        showToast(item.status === 'bought' ? '✅ Segnato come comprato!' : '⏳ Rimesso da comprare');
        onDataChangedByUser(itemId);
        return;
      }

      if (e.target.closest('[data-action="edit"]')) {
        openEditMaterialModal(item);
        return;
      }

      // ELIMINAZIONE MATERIALE
      if (e.target.closest('[data-action="delete"]')) {
        if (confirm(`Vuoi eliminare definitivamente "${item.name}"?`)) {
          tombstones.add(itemId);
          dirtyIds.delete(itemId);
          items = items.filter(it => it.id !== itemId);
          sendDirectDeleteGet(itemId);
          showToast('🗑️ Materiale eliminato');
          onDataChangedByUser();
        }
        return;
      }
    });

    // Modal Lavoro
    elements.btnCloseWorkModal.addEventListener('click', () => closeModal(elements.modalWork));
    elements.btnCancelWork.addEventListener('click', () => closeModal(elements.modalWork));
    elements.workTotalPriceInput.addEventListener('input', updateLiveWorkDue);
    elements.workPaidAmountInput.addEventListener('input', updateLiveWorkDue);

    elements.formWork.addEventListener('submit', (e) => {
      e.preventDefault();
      if (!elements.modalWork.classList.contains('is-open')) return;
      const id = elements.workIdInput.value || 'work-' + Date.now() + '-' + Math.random().toString(36).substring(2, 6);
      const isExisting = works.some(w => w.id === id);
      const total = parsePrice(elements.workTotalPriceInput.value);
      const paid = parsePrice(elements.workPaidAmountInput.value);

      const newWork = {
        id: id,
        title: elements.workTitleInput.value.trim(),
        worker: elements.workWorkerInput.value.trim(),
        totalPrice: total,
        paidAmount: paid,
        dueAmount: Math.max(0, total - paid),
        status: elements.workStatusSelect.value,
        notes: elements.workNotesInput.value.trim(),
        updatedAt: new Date().toISOString()
      };

      tombstones.delete(id);

      if (isExisting) {
        works = works.map(w => w.id === id ? newWork : w);
        showToast('✏️ Lavoro aggiornato!');
      } else {
        works.unshift(newWork);
        showToast('🔨 Lavoro aggiunto!');
      }

      closeModal(elements.modalWork);
      onDataChangedByUser(id);
    });

    // Lavori Card Delegation
    elements.worksContainer.addEventListener('click', (e) => {
      const card = e.target.closest('.work-card');
      if (!card) return;
      const workId = card.dataset.id;
      const work = works.find(w => w.id === workId);
      if (!work) return;

      if (e.target.closest('[data-action="quick-pay"]')) {
        openQuickPayModal(work);
        return;
      }
      if (e.target.closest('[data-action="edit-work"]')) {
        openEditWorkModal(work);
        return;
      }
      if (e.target.closest('[data-action="delete-work"]')) {
        if (confirm(`Vuoi eliminare definitivamente il lavoro "${work.title}"?`)) {
          tombstones.add(workId);
          dirtyIds.delete(workId);
          works = works.filter(w => w.id !== workId);
          sendDirectDeleteGet(workId);
          showToast('🗑️ Lavoro eliminato');
          onDataChangedByUser();
        }
        return;
      }
    });

    // Modal Finanziamento
    elements.btnCloseFinModal.addEventListener('click', () => closeModal(elements.modalFinancing));
    elements.btnCancelFin.addEventListener('click', () => closeModal(elements.modalFinancing));
    elements.finAmountInput.addEventListener('input', updateLiveFinancingCalculation);
    elements.finAutoCapital.addEventListener('change', () => {
      const cur = financings.find(f => f.id === elements.finIdInput.value);
      if (!elements.finAutoCapital.checked && cur) elements.finAmountInput.value = round2(calcFinancing(cur).capital);
      applyFinAmountMode(cur || null, elements.finAmountInput.value);
    });
    elements.finInstallmentsSelect.addEventListener('change', updateLiveFinancingCalculation);
    elements.finInterestTypeSelect.addEventListener('change', () => {
      toggleInterestInput();
      updateLiveFinancingCalculation();
    });
    elements.finInterestValInput.addEventListener('input', updateLiveFinancingCalculation);

    elements.formFinancing.addEventListener('submit', (e) => {
      e.preventDefault();
      if (!elements.modalFinancing.classList.contains('is-open')) return;
      const id = elements.finIdInput.value || 'fin-' + Date.now() + '-' + Math.random().toString(36).substring(2, 6);
      const isExisting = financings.some(f => f.id === id);

      const autoCapital = elements.finAutoCapital.checked;
      const existingFin = financings.find(f => f.id === id);
      const amount = (autoCapital && existingFin)
        ? calcFinancing(Object.assign({}, existingFin, { autoCapital: true })).linkedSum
        : parsePrice(elements.finAmountInput.value);
      const rateCount = parseInt(elements.finInstallmentsSelect.value, 10) || 10;
      const interestType = elements.finInterestTypeSelect.value;
      const interestVal = parsePrice(elements.finInterestValInput.value);

      let interests = 0;
      if (interestType === 'percent') interests = amount * (interestVal / 100);
      else if (interestType === 'fixed') interests = interestVal;

      const totalWithInterest = amount + interests;
      const monthly = rateCount > 0 ? (totalWithInterest / rateCount) : 0;

      const newFin = {
        id: id,
        name: elements.finNameInput.value.trim(),
        autoCapital: autoCapital,
        totalAmount: amount,
        installmentsCount: rateCount,
        interestType: interestType,
        interestValue: interestVal,
        totalWithInterest: totalWithInterest,
        monthlyInstallment: monthly,
        startDate: elements.finStartDateInput.value.trim(),
        notes: elements.finNotesInput.value.trim(),
        updatedAt: new Date().toISOString()
      };

      tombstones.delete(id);

      const touchedIds = [id];
      if (isExisting) {
        financings = financings.map(f => f.id === id ? newFin : f);
        items.forEach(it => {
          if (it.financingId === id) {
            it.financingName = newFin.name;
            it.updatedAt = newFin.updatedAt;
            touchedIds.push(it.id);
          }
        });
        showToast('✏️ Finanziamento aggiornato!');
      } else {
        financings.unshift(newFin);
        showToast('💳 Nuovo finanziamento creato!');
      }

      closeModal(elements.modalFinancing);
      // Se il piano e' stato creato mentre si compilava un materiale, lo seleziona subito in quel modulo
      if (elements.modalItem.classList.contains('is-open')) {
        isAnyModalOpen = true;
        document.body.style.overflow = 'hidden';
        populateFinancingDropdown(id);
      }
      onDataChangedByUser(touchedIds);
    });

    elements.financingsContainer.addEventListener('click', (e) => {
      const card = e.target.closest('.financing-card');
      if (!card) return;
      const finId = card.dataset.id;
      const fin = financings.find(f => f.id === finId);
      if (!fin) return;

      if (e.target.closest('[data-action="toggle-fin-items"]')) {
        if (expandedFinancingIds.has(finId)) expandedFinancingIds.delete(finId);
        else expandedFinancingIds.add(finId);
        renderFinancingsList();
        return;
      }

      if (e.target.closest('[data-action="edit-fin"]')) {
        openEditFinancingModal(fin);
        return;
      }
      if (e.target.closest('[data-action="delete-fin"]')) {
        if (confirm(`Vuoi eliminare il finanziamento "${fin.name}"?`)) {
          tombstones.add(finId);
          dirtyIds.delete(finId);
          financings = financings.filter(f => f.id !== finId);
          const unlinkedIds = [];
          items.forEach(it => {
            if (it.financingId === finId) {
              it.financingId = '';
              it.financingName = '';
              it.updatedAt = new Date().toISOString();
              unlinkedIds.push(it.id);
            }
          });
          sendDirectDeleteGet(finId);
          showToast('🗑️ Finanziamento eliminato');
          onDataChangedByUser(unlinkedIds);
        }
        return;
      }
    });

    // Acconto rapido buttons
    elements.btnCloseWorkPayModal.addEventListener('click', () => closeModal(elements.modalWorkPayment));
    elements.btnCancelWorkPay.addEventListener('click', () => closeModal(elements.modalWorkPayment));

    elements.btnWorkPayFull.addEventListener('click', () => {
      if (!selectedWorkForPayment) return;
      selectedWorkForPayment.paidAmount = selectedWorkForPayment.totalPrice;
      selectedWorkForPayment.dueAmount = 0;
      selectedWorkForPayment.status = 'completed';
      selectedWorkForPayment.updatedAt = new Date().toISOString();
      const wid = selectedWorkForPayment.id;
      showToast('💰 Lavoro saldato al 100%!');
      closeModal(elements.modalWorkPayment);
      onDataChangedByUser(wid);
    });

    elements.btnConfirmWorkPay.addEventListener('click', () => {
      if (!selectedWorkForPayment) return;
      const amountToAdd = parsePrice(elements.workQuickPayAmount.value);
      selectedWorkForPayment.paidAmount = Math.min(selectedWorkForPayment.totalPrice, (selectedWorkForPayment.paidAmount || 0) + amountToAdd);
      selectedWorkForPayment.dueAmount = Math.max(0, selectedWorkForPayment.totalPrice - selectedWorkForPayment.paidAmount);
      if (selectedWorkForPayment.dueAmount === 0) selectedWorkForPayment.status = 'completed';
      selectedWorkForPayment.updatedAt = new Date().toISOString();
      const wid = selectedWorkForPayment.id;
      showToast('💵 Acconto registrato!');
      closeModal(elements.modalWorkPayment);
      onDataChangedByUser(wid);
    });

    // Toggle pannelli filtri avanzati su mobile
    [
      [elements.btnToggleMatFilters, elements.matFiltersCollapse],
      [elements.btnToggleWorksFilters, elements.worksFiltersCollapse],
      [elements.btnTogglePurchaseFilters, elements.purchaseFiltersCollapse]
    ].forEach(([btnEl, panelEl]) => {
      if (btnEl && panelEl) {
        btnEl.addEventListener('click', () => {
          const open = panelEl.classList.toggle('is-open');
          btnEl.classList.toggle('is-open', open);
          btnEl.setAttribute('aria-expanded', String(open));
        });
      }
    });

    // Vista / Raggruppamento Materiali
    if (elements.matViewSwitcher) {
      elements.matViewSwitcher.addEventListener('click', (e) => {
        const b = e.target.closest('[data-mat-view]');
        if (!b) return;
        matViewMode = b.dataset.matView;
        elements.matViewSwitcher.querySelectorAll('[data-mat-view]').forEach(p => p.classList.toggle('active', p === b));
        renderMaterialsList();
      });
    }

    // Rimozione singolo chip filtro Materiali
    if (elements.matActiveChips) {
      elements.matActiveChips.addEventListener('click', (e) => {
        const chip = e.target.closest('[data-clear-mat]');
        if (!chip) return;
        const k = chip.dataset.clearMat;
        if (k === 'search') { currentSearchQuery = ''; elements.searchInput.value = ''; elements.searchClearBtn.style.display = 'none'; }
        if (k === 'room') {
          currentFilterRoom = 'all';
          elements.roomPills.forEach(p => p.classList.toggle('active', p.dataset.room === 'all'));
        }
        if (k === 'store') { currentFilterStore = 'all'; if (elements.filterStore) elements.filterStore.value = 'all'; }
        if (k === 'payment') { currentFilterPayment = 'all'; if (elements.filterPayment) elements.filterPayment.value = 'all'; }
        if (k === 'status') { currentFilterStatus = 'all'; if (elements.filterStatus) elements.filterStatus.value = 'all'; }
        if (k === 'priority') { currentFilterPriority = 'all'; if (elements.filterPriority) elements.filterPriority.value = 'all'; }
        if (k === 'price') { currentFilterPriceRange = 'all'; if (elements.filterPriceRange) elements.filterPriceRange.value = 'all'; }
        renderMaterialsList();
      });
    }

    // Filtri Materiali
    elements.searchInput.addEventListener('input', () => {
      currentSearchQuery = elements.searchInput.value.trim().toLowerCase();
      elements.searchClearBtn.style.display = currentSearchQuery ? 'block' : 'none';
      renderMaterialsList();
    });

    elements.searchClearBtn.addEventListener('click', () => {
      elements.searchInput.value = '';
      currentSearchQuery = '';
      elements.searchClearBtn.style.display = 'none';
      renderMaterialsList();
    });

    elements.roomPills.forEach(pill => {
      pill.addEventListener('click', () => {
        elements.roomPills.forEach(p => p.classList.remove('active'));
        pill.classList.add('active');
        currentFilterRoom = pill.dataset.room;
        renderMaterialsList();
      });
    });

    elements.filterStore.addEventListener('change', () => {
      currentFilterStore = elements.filterStore.value;
      renderMaterialsList();
    });

    elements.filterPayment.addEventListener('change', () => {
      currentFilterPayment = elements.filterPayment.value;
      renderMaterialsList();
    });

    if (elements.filterPriority) {
      elements.filterPriority.addEventListener('change', () => {
        currentFilterPriority = elements.filterPriority.value;
        renderMaterialsList();
      });
    }

    if (elements.filterPriceRange) {
      elements.filterPriceRange.addEventListener('change', () => {
        currentFilterPriceRange = elements.filterPriceRange.value;
        renderMaterialsList();
      });
    }

    elements.filterStatus.addEventListener('change', () => {
      currentFilterStatus = elements.filterStatus.value;
      renderMaterialsList();
    });

    elements.sortItems.addEventListener('change', () => {
      currentSort = elements.sortItems.value;
      renderMaterialsList();
    });

    if (elements.btnResetFiltersMat) {
      elements.btnResetFiltersMat.addEventListener('click', () => {
        currentFilterRoom = 'all';
        currentFilterStore = 'all';
        currentFilterPayment = 'all';
        currentFilterPriority = 'all';
        currentFilterPriceRange = 'all';
        currentFilterStatus = 'all';
        currentSearchQuery = '';
        elements.searchInput.value = '';
        elements.searchClearBtn.style.display = 'none';
        elements.roomPills.forEach(p => {
          if (p.dataset.room === 'all') p.classList.add('active');
          else p.classList.remove('active');
        });
        if (elements.filterStore) elements.filterStore.value = 'all';
        if (elements.filterPayment) elements.filterPayment.value = 'all';
        if (elements.filterPriority) elements.filterPriority.value = 'all';
        if (elements.filterPriceRange) elements.filterPriceRange.value = 'all';
        if (elements.filterStatus) elements.filterStatus.value = 'all';
        renderMaterialsList();
      });
    }

    // Vista / Pillole / Filtri Lavori
    if (elements.worksViewSwitcher) {
      elements.worksViewSwitcher.addEventListener('click', (e) => {
        const b = e.target.closest('[data-works-view]');
        if (!b) return;
        worksViewMode = b.dataset.worksView;
        elements.worksViewSwitcher.querySelectorAll('[data-works-view]').forEach(p => p.classList.toggle('active', p === b));
        renderWorksList();
      });
    }

    if (elements.workerPillsContainer) {
      elements.workerPillsContainer.addEventListener('click', (e) => {
        const p = e.target.closest('[data-worker]');
        if (!p) return;
        currentWorksWorker = p.dataset.worker;
        if (elements.filterWorksWorker) elements.filterWorksWorker.value = currentWorksWorker;
        updateWorkerFilterOptions();
        renderWorksList();
      });
    }

    if (elements.worksActiveChips) {
      elements.worksActiveChips.addEventListener('click', (e) => {
        const chip = e.target.closest('[data-clear-works]');
        if (!chip) return;
        const k = chip.dataset.clearWorks;
        if (k === 'search') { currentWorksSearchQuery = ''; elements.searchWorksInput.value = ''; elements.searchWorksClearBtn.style.display = 'none'; }
        if (k === 'worker') { currentWorksWorker = 'all'; if (elements.filterWorksWorker) elements.filterWorksWorker.value = 'all'; updateWorkerFilterOptions(); }
        if (k === 'status') { currentWorksStatus = 'all'; if (elements.filterWorksStatus) elements.filterWorksStatus.value = 'all'; }
        if (k === 'due') { currentWorksDue = 'all'; if (elements.filterWorksDue) elements.filterWorksDue.value = 'all'; }
        if (k === 'price') { currentWorksPriceRange = 'all'; if (elements.filterWorksPrice) elements.filterWorksPrice.value = 'all'; }
        renderWorksList();
      });
    }

    elements.searchWorksInput.addEventListener('input', () => {
      currentWorksSearchQuery = elements.searchWorksInput.value.trim().toLowerCase();
      elements.searchWorksClearBtn.style.display = currentWorksSearchQuery ? 'block' : 'none';
      renderWorksList();
    });

    elements.searchWorksClearBtn.addEventListener('click', () => {
      elements.searchWorksInput.value = '';
      currentWorksSearchQuery = '';
      elements.searchWorksClearBtn.style.display = 'none';
      renderWorksList();
    });

    elements.filterWorksStatus.addEventListener('change', () => {
      currentWorksStatus = elements.filterWorksStatus.value;
      renderWorksList();
    });

    elements.filterWorksDue.addEventListener('change', () => {
      currentWorksDue = elements.filterWorksDue.value;
      renderWorksList();
    });

    if (elements.filterWorksWorker) {
      elements.filterWorksWorker.addEventListener('change', () => {
        currentWorksWorker = elements.filterWorksWorker.value;
        updateWorkerFilterOptions();
        renderWorksList();
      });
    }

    if (elements.filterWorksPrice) {
      elements.filterWorksPrice.addEventListener('change', () => {
        currentWorksPriceRange = elements.filterWorksPrice.value;
        renderWorksList();
      });
    }

    if (elements.sortWorks) {
      elements.sortWorks.addEventListener('change', () => {
        currentWorksSort = elements.sortWorks.value;
        renderWorksList();
      });
    }

    if (elements.btnResetFiltersWorks) {
      elements.btnResetFiltersWorks.addEventListener('click', () => {
        currentWorksStatus = 'all';
        currentWorksDue = 'all';
        currentWorksWorker = 'all';
        currentWorksPriceRange = 'all';
        currentWorksSearchQuery = '';
        elements.searchWorksInput.value = '';
        elements.searchWorksClearBtn.style.display = 'none';
        if (elements.filterWorksStatus) elements.filterWorksStatus.value = 'all';
        if (elements.filterWorksDue) elements.filterWorksDue.value = 'all';
        if (elements.filterWorksWorker) elements.filterWorksWorker.value = 'all';
        if (elements.filterWorksPrice) elements.filterWorksPrice.value = 'all';
        updateWorkerFilterOptions();
        renderWorksList();
      });
    }

    // Modal & Filtri Spese Compravendita
    if (elements.btnClosePurchaseModal) elements.btnClosePurchaseModal.addEventListener('click', () => closeModal(elements.modalPurchase));
    if (elements.btnCancelPurchase) elements.btnCancelPurchase.addEventListener('click', () => closeModal(elements.modalPurchase));

    if (elements.formPurchase) {
      elements.formPurchase.addEventListener('submit', (e) => {
        e.preventDefault();
        if (!elements.modalPurchase.classList.contains('is-open')) return;
        const id = elements.purchaseIdInput.value || 'item-' + Date.now() + '-' + Math.random().toString(36).substring(2, 6);
        const isExisting = items.some(it => it.id === id);

        const newPurchaseItem = {
          id: id,
          name: elements.purchaseNameInput.value.trim(),
          room: 'compravendita',
          store: elements.purchaseStoreInput.value.trim(),
          price: parsePrice(elements.purchasePriceInput.value),
          quantity: parseInt(elements.purchaseQuantityInput.value, 10) || 1,
          paymentStatus: elements.purchasePaymentStatusSelect.value,
          financingId: '',
          financingName: '',
          dimensions: '',
          color: '',
          priority: 'Media',
          status: elements.purchaseStatusSelect.value,
          link: elements.purchaseLinkInput.value.trim(),
          notes: elements.purchaseNotesInput.value.trim(),
          updatedAt: new Date().toISOString()
        };

        tombstones.delete(id);

        if (isExisting) {
          items = items.map(it => it.id === id ? newPurchaseItem : it);
          showToast('✏️ Spesa compravendita aggiornata!');
        } else {
          items.unshift(newPurchaseItem);
          showToast('🏛️ Spesa compravendita aggiunta!');
        }

        closeModal(elements.modalPurchase);
        onDataChangedByUser(id);
      });
    }

    if (elements.purchaseContainer) {
      elements.purchaseContainer.addEventListener('click', (e) => {
        const card = e.target.closest('.item-card');
        if (!card) return;
        const itemId = card.dataset.id;
        const item = items.find(it => it.id === itemId);
        if (!item) return;

        if (e.target.closest('[data-action="toggle-purchase-bought"]')) {
          item.status = item.status === 'bought' ? 'pending' : 'bought';
          item.updatedAt = new Date().toISOString();
          showToast(item.status === 'bought' ? '✅ Spesa segnata come pagata/registrata!' : '⏳ Rimessa in sospeso');
          onDataChangedByUser(itemId);
          return;
        }

        if (e.target.closest('[data-action="edit-purchase"]')) {
          openEditPurchaseModal(item);
          return;
        }

        if (e.target.closest('[data-action="delete-purchase"]')) {
          if (confirm(`Vuoi eliminare definitivamente "${item.name}"?`)) {
            tombstones.add(itemId);
            dirtyIds.delete(itemId);
            items = items.filter(it => it.id !== itemId);
            sendDirectDeleteGet(itemId);
            showToast('🗑️ Spesa compravendita eliminata');
            onDataChangedByUser();
          }
          return;
        }
      });
    }

    if (elements.searchPurchaseInput) {
      elements.searchPurchaseInput.addEventListener('input', () => {
        currentPurchaseSearchQuery = elements.searchPurchaseInput.value.trim().toLowerCase();
        elements.searchPurchaseClearBtn.style.display = currentPurchaseSearchQuery ? 'block' : 'none';
        renderPurchaseList();
      });
    }

    if (elements.searchPurchaseClearBtn) {
      elements.searchPurchaseClearBtn.addEventListener('click', () => {
        elements.searchPurchaseInput.value = '';
        currentPurchaseSearchQuery = '';
        elements.searchPurchaseClearBtn.style.display = 'none';
        renderPurchaseList();
      });
    }

    if (elements.purchaseViewSwitcher) {
      elements.purchaseViewSwitcher.addEventListener('click', (e) => {
        const b = e.target.closest('[data-purchase-view]');
        if (!b) return;
        purchaseViewMode = b.dataset.purchaseView;
        elements.purchaseViewSwitcher.querySelectorAll('[data-purchase-view]').forEach(p => p.classList.toggle('active', p === b));
        renderPurchaseList();
      });
    }

    if (elements.purchaseActiveChips) {
      elements.purchaseActiveChips.addEventListener('click', (e) => {
        const chip = e.target.closest('[data-clear-purchase]');
        if (!chip) return;
        const k = chip.dataset.clearPurchase;
        if (k === 'search') { currentPurchaseSearchQuery = ''; elements.searchPurchaseInput.value = ''; elements.searchPurchaseClearBtn.style.display = 'none'; }
        if (k === 'store') { currentPurchaseStore = 'all'; if (elements.filterPurchaseStore) elements.filterPurchaseStore.value = 'all'; }
        if (k === 'payment') { currentPurchasePayment = 'all'; if (elements.filterPurchasePayment) elements.filterPurchasePayment.value = 'all'; }
        if (k === 'status') { currentPurchaseStatus = 'all'; if (elements.filterPurchaseStatus) elements.filterPurchaseStatus.value = 'all'; }
        renderPurchaseList();
      });
    }

    if (elements.filterPurchaseStore) {
      elements.filterPurchaseStore.addEventListener('change', () => {
        currentPurchaseStore = elements.filterPurchaseStore.value;
        renderPurchaseList();
      });
    }

    if (elements.filterPurchasePayment) {
      elements.filterPurchasePayment.addEventListener('change', () => {
        currentPurchasePayment = elements.filterPurchasePayment.value;
        renderPurchaseList();
      });
    }

    if (elements.filterPurchaseStatus) {
      elements.filterPurchaseStatus.addEventListener('change', () => {
        currentPurchaseStatus = elements.filterPurchaseStatus.value;
        renderPurchaseList();
      });
    }

    if (elements.sortPurchase) {
      elements.sortPurchase.addEventListener('change', () => {
        currentPurchaseSort = elements.sortPurchase.value;
        renderPurchaseList();
      });
    }

    if (elements.btnResetFiltersPurchase) {
      elements.btnResetFiltersPurchase.addEventListener('click', () => {
        currentPurchaseStore = 'all';
        currentPurchasePayment = 'all';
        currentPurchaseStatus = 'all';
        currentPurchaseSearchQuery = '';
        elements.searchPurchaseInput.value = '';
        elements.searchPurchaseClearBtn.style.display = 'none';
        if (elements.filterPurchaseStore) elements.filterPurchaseStore.value = 'all';
        if (elements.filterPurchasePayment) elements.filterPurchasePayment.value = 'all';
        if (elements.filterPurchaseStatus) elements.filterPurchaseStatus.value = 'all';
        renderPurchaseList();
      });
    }

    // Header Actions
    elements.btnOpenSync.addEventListener('click', () => openModal(elements.modalSync));
    elements.btnCloseSyncModal.addEventListener('click', () => closeModal(elements.modalSync));
    elements.btnCloseSync.addEventListener('click', () => closeModal(elements.modalSync));

    // Settings Modal (Rotella)
    elements.btnOpenSettings.addEventListener('click', openSettingsModal);
    elements.btnCloseSettingsModal.addEventListener('click', () => closeModal(elements.modalSettings));
    elements.btnCloseSettings.addEventListener('click', () => closeModal(elements.modalSettings));
    elements.btnDangerResetAll.addEventListener('click', resetAllAppData);
    elements.btnDangerResetMaterials.addEventListener('click', resetMaterialsOnly);
    elements.btnDangerResetWorks.addEventListener('click', resetWorksOnly);
    elements.btnSettingsExportBackup.addEventListener('click', exportBackupJson);
    elements.btnSettingsImportBackupTrigger.addEventListener('click', () => elements.importBackupFile.click());

    elements.btnForceSync.addEventListener('click', () => {
      showToast('🔄 Forzatura sincronizzazione...');
      pullFromCloud({ silent: false });   // scarica, unisce e, se serve, rimanda al foglio
    });

    elements.btnExportBackup.addEventListener('click', exportBackupJson);
    elements.btnImportBackupTrigger.addEventListener('click', () => elements.importBackupFile.click());
    elements.importBackupFile.addEventListener('change', importBackupJson);

    elements.btnOpenShare.addEventListener('click', () => openModal(elements.modalShare));
    elements.btnCloseShareModal.addEventListener('click', () => closeModal(elements.modalShare));
    elements.btnCloseShare.addEventListener('click', () => closeModal(elements.modalShare));

    elements.btnShareWhatsapp.addEventListener('click', shareViaWhatsApp);
    elements.btnCopyClipboard.addEventListener('click', copyListToClipboard);
    elements.btnExportCsv.addEventListener('click', exportCsv);

    [elements.modalItem, elements.modalWork, elements.modalPurchase, elements.modalFinancing, elements.modalWorkPayment, elements.modalSync, elements.modalShare, elements.modalSettings].filter(Boolean).forEach(m => {
      m.addEventListener('click', (e) => {
        if (e.target === m) closeModal(m);
      });
    });

    window.addEventListener('online', () => {
      showToast('🌐 Tornato online! Sincronizzazione...');
      pullFromCloud({ silent: true });
    });

    window.addEventListener('offline', () => {
      showToast('📶 Sei offline. Le modifiche sono memorizzate sul telefono.');
      updateSyncBadge('offline');
    });
  }

  function switchTab(tab) {
    currentTab = tab;
    elements.tabMaterials.classList.toggle('active', tab === 'materials');
    elements.tabWorks.classList.toggle('active', tab === 'works');
    if (elements.tabPurchase) elements.tabPurchase.classList.toggle('active', tab === 'purchase');
    elements.tabFinancings.classList.toggle('active', tab === 'financings');

    elements.submetricsMaterials.style.display = tab === 'materials' ? 'grid' : 'none';
    elements.submetricsWorks.style.display = tab === 'works' ? 'grid' : 'none';
    if (elements.submetricsPurchase) elements.submetricsPurchase.style.display = tab === 'purchase' ? 'grid' : 'none';
    elements.submetricsFinancings.style.display = tab === 'financings' ? 'grid' : 'none';

    elements.filtersMaterialsSection.style.display = tab === 'materials' ? 'flex' : 'none';
    elements.filtersWorksSection.style.display = tab === 'works' ? 'flex' : 'none';
    if (elements.filtersPurchaseSection) elements.filtersPurchaseSection.style.display = tab === 'purchase' ? 'flex' : 'none';
    elements.filtersFinancingsSection.style.display = tab === 'financings' ? 'flex' : 'none';

    elements.itemsContainer.style.display = tab === 'materials' ? 'flex' : 'none';
    elements.worksContainer.style.display = tab === 'works' ? 'flex' : 'none';
    if (elements.purchaseContainer) elements.purchaseContainer.style.display = tab === 'purchase' ? 'flex' : 'none';
    elements.financingsContainer.style.display = tab === 'financings' ? 'flex' : 'none';

    if (tab === 'materials') elements.fabLabel.textContent = 'Aggiungi Materiale';
    else if (tab === 'works') elements.fabLabel.textContent = 'Aggiungi Lavoro';
    else if (tab === 'purchase') elements.fabLabel.textContent = 'Aggiungi Spesa';
    else elements.fabLabel.textContent = 'Nuovo Finanziamento';

    renderAll();
  }

  // --- SHARE & BACKUP ---
  function generateShareText() {
    let text = `🏠 *CASA BURJASSOT - RIEPILOGO COMPLETO*\n`;
    text += `Aggiornato al: ${new Date().toLocaleDateString('it-IT')}\n\n`;

    const materialItems = getMaterialItems();
    const purchaseItems = getPurchaseItems();

    let matTotal = 0, matFinanced = 0, matPaid = 0, matDue = 0;
    materialItems.forEach(it => {
      const c = (it.price || 0) * (it.quantity || 1);
      matTotal += c;
      if (it.paymentStatus === 'financed') matFinanced += c;
      else if (it.paymentStatus === 'paid_cash') matPaid += c;
      else matDue += c;
    });

    let purchaseTotal = 0, purchaseFinanced = 0, purchasePaid = 0, purchaseDue = 0;
    purchaseItems.forEach(it => {
      const c = (it.price || 0) * (it.quantity || 1);
      purchaseTotal += c;
      if (it.paymentStatus === 'financed') purchaseFinanced += c;
      else if (it.paymentStatus === 'paid_cash') purchasePaid += c;
      else purchaseDue += c;
    });

    let worksTotal = 0, worksPaid = 0, worksDue = 0;
    works.forEach(w => {
      worksTotal += (w.totalPrice || 0);
      worksPaid += (w.paidAmount || 0);
      worksDue += Math.max(0, (w.totalPrice || 0) - (w.paidAmount || 0));
    });

    let monthlyRateTotal = 0;
    financings.forEach(f => {
      monthlyRateTotal += calcFinancing(f).monthly;
    });

    const grand = matTotal + worksTotal + purchaseTotal;
    const totPaid = matPaid + worksPaid + purchasePaid;
    const totDue = matDue + worksDue + purchaseDue;

    text += `💰 *QUADRO ECONOMICO:*\n`;
    text += `• Spesa Totale Prevista: *${formatCurrency(grand)}*\n`;
    text += `  - Materiali: ${formatCurrency(matTotal)} | Lavori: ${formatCurrency(worksTotal)} | Compravendita: ${formatCurrency(purchaseTotal)}\n`;
    text += `• Totale Finanziato: *${formatCurrency(matFinanced + purchaseFinanced)}* (Rata complessiva: *${formatCurrency(monthlyRateTotal)}/mese*)\n`;
    text += `• Già Pagato Cash: *${formatCurrency(totPaid)}*\n`;
    text += `• Residuo da Saldare Cash: *${formatCurrency(totDue)}*\n\n`;

    if (purchaseItems.length > 0) {
      text += `🏛️ *SPESE COMPRAVENDITA (${purchaseItems.length} - Tot. ${formatCurrency(purchaseTotal)}):*\n`;
      purchaseItems.forEach(it => {
        const cost = formatCurrency((it.price || 0) * (it.quantity || 1));
        const st = it.store ? ` (${it.store})` : '';
        text += `• ${it.name.replace(/^Spese compravendita\s*-\s*/i, '')}: *${cost}*${st}\n`;
      });
      text += `\n`;
    }

    if (financings.length > 0) {
      text += `💳 *PIANI DI FINANZIAMENTO (${financings.length}):*\n`;
      financings.forEach(f => {
        const c = calcFinancing(f);
        text += `• ${f.name}: ${formatCurrency(c.capital)} in ${c.rateCount} rate da *${formatCurrency(c.monthly)}/mese*\n`;
      });
      text += `\n`;
    }

    if (works.length > 0) {
      text += `🔨 *LAVORI & MANODOPERA (${works.length}):*\n`;
      works.forEach(w => {
        const dovuto = Math.max(0, (w.totalPrice || 0) - (w.paidAmount || 0));
        text += `• ${w.title} (${w.worker || 'Professionista'}): Concordato ${formatCurrency(w.totalPrice)} | Pagato: ${formatCurrency(w.paidAmount)} | Da saldare: *${formatCurrency(dovuto)}*\n`;
      });
      text += `\n`;
    }

    const pendingMat = materialItems.filter(it => it.status !== 'bought');
    text += `📦 *MATERIALI DA COMPRARE (${pendingMat.length}):*\n`;
    pendingMat.forEach(it => {
      const cost = it.price ? ` - ${formatCurrency(it.price * (it.quantity || 1))}` : '';
      const st = it.store ? ` (${it.store})` : '';
      const fin = it.paymentStatus === 'financed' ? ` [Finanziato: ${it.financingName || 'A rate'}]` : '';
      text += `• ${it.name}${cost}${st}${fin}\n`;
    });

    return text;
  }

  function shareViaWhatsApp() {
    const text = generateShareText();
    window.open(`https://wa.me/?text=${encodeURIComponent(text)}`, '_blank');
  }

  function copyListToClipboard() {
    const text = generateShareText();
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(() => {
        showToast('📋 Testo riepilogo copiato!');
        closeModal(elements.modalShare);
      }).catch(() => fallbackCopy(text));
    } else {
      fallbackCopy(text);
    }
  }

  function fallbackCopy(text) {
    const ta = document.createElement('textarea');
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    document.body.removeChild(ta);
    showToast('📋 Testo riepilogo copiato!');
    closeModal(elements.modalShare);
  }

  function exportCsv() {
    let csv = '\uFEFF';
    csv += 'SEZIONE MATERIALI & MOBILI\r\n';
    csv += 'Nome;Stanza;Negozio;Prezzo;Quantita;Totale;Modalita Pagamento;Finanziamento Collegato;Dimensioni;Colore;Priorita;Stato;Note\r\n';
    getMaterialItems().forEach(it => {
      csv += [
        `"${(it.name || '').replace(/"/g, '""')}"`,
        `"${(it.room || '').replace(/"/g, '""')}"`,
        `"${(it.store || '').replace(/"/g, '""')}"`,
        it.price || 0,
        it.quantity || 1,
        (it.price || 0) * (it.quantity || 1),
        it.paymentStatus === 'financed' ? 'Finanziato' : (it.paymentStatus === 'paid_cash' ? 'Pagato Cash' : 'Da Pagare Cash'),
        `"${(it.financingName || '').replace(/"/g, '""')}"`,
        `"${(it.dimensions || '').replace(/"/g, '""')}"`,
        `"${(it.color || '').replace(/"/g, '""')}"`,
        `"${(it.priority || '').replace(/"/g, '""')}"`,
        `"${(it.status || '').replace(/"/g, '""')}"`,
        `"${(it.notes || '').replace(/"/g, '""')}"`
      ].join(';') + '\r\n';
    });

    csv += '\r\n\r\nSEZIONE SPESE COMPRAVENDITA\r\n';
    csv += 'Descrizione;Ente / Fornitore;Importo;Quantita;Totale;Modalita Pagamento;Stato;Note\r\n';
    getPurchaseItems().forEach(it => {
      csv += [
        `"${(it.name || '').replace(/"/g, '""')}"`,
        `"${(it.store || '').replace(/"/g, '""')}"`,
        it.price || 0,
        it.quantity || 1,
        (it.price || 0) * (it.quantity || 1),
        it.paymentStatus === 'financed' ? 'Finanziato' : (it.paymentStatus === 'paid_cash' ? 'Pagato Cash' : 'Da Pagare Cash'),
        `"${(it.status || '').replace(/"/g, '""')}"`,
        `"${(it.notes || '').replace(/"/g, '""')}"`
      ].join(';') + '\r\n';
    });

    csv += '\r\n\r\nSEZIONE LAVORI & MANODOPERA\r\n';
    csv += 'Titolo Lavoro;Professionista;Prezzo Concordato;Gia Pagato;Residuo Dovuto;Stato;Note\r\n';
    works.forEach(w => {
      const conc = w.totalPrice || 0;
      const pag = w.paidAmount || 0;
      csv += [
        `"${(w.title || '').replace(/"/g, '""')}"`,
        `"${(w.worker || '').replace(/"/g, '""')}"`,
        conc,
        pag,
        Math.max(0, conc - pag),
        `"${(w.status || '').replace(/"/g, '""')}"`,
        `"${(w.notes || '').replace(/"/g, '""')}"`
      ].join(';') + '\r\n';
    });

    csv += '\r\n\r\nSEZIONE PIANI DI FINANZIAMENTO\r\n';
    csv += 'Nome Piano;Capitale;Numero Rate;Tipo Interesse;Valore Interesse;Totale Con Interessi;Rata Mensile;Data Inizio;Note\r\n';
    financings.forEach(f => {
      const c = calcFinancing(f);
      csv += [
        `"${(f.name || '').replace(/"/g, '""')}"`,
        round2(c.capital),
        c.rateCount,
        `"${f.interestType || 'zero'}"`,
        f.interestValue || 0,
        round2(c.total),
        round2(c.monthly),
        `"${(f.startDate || '').replace(/"/g, '""')}"`,
        `"${(f.notes || '').replace(/"/g, '""')}"`
      ].join(';') + '\r\n';
    });

    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = `casa-burjassot-completo-${new Date().toISOString().slice(0, 10)}.csv`;
    link.click();
    showToast('📊 File Excel CSV scaricato!');
  }

  function exportBackupJson() {
    const backup = {
      version: 5,
      exportDate: new Date().toISOString(),
      items: items,
      works: works,
      financings: financings
    };
    const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = `casa-burjassot-backup-${new Date().toISOString().slice(0, 10)}.json`;
    link.click();
    showToast('📥 Backup JSON scaricato!');
  }

  function importBackupJson(e) {
    const file = e.target.files[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = (evt) => {
      try {
        const json = JSON.parse(evt.target.result);
        const now = new Date().toISOString();
        const stamp = (arr) => (Array.isArray(arr) ? arr : [])
          .filter(o => o && o.id)
          .map(o => Object.assign({}, o, { updatedAt: now }));   // data nuova: l'importato vince
        const impItems = Array.isArray(json) ? stamp(json) : stamp(json.items);
        const impWorks = stamp(json.works);
        const impFin = stamp(json.financings);

        // Unisce (non sostituisce) e toglie dagli eliminati cio' che si sta ripristinando di proposito
        [...impItems, ...impWorks, ...impFin].forEach(o => {
          tombstones.delete(o.id);
          undeleteQueue.add(o.id);
          dirtyIds.add(o.id);
        });
        saveUndeleteQueue();
        items = mergeById(items, impItems, new Set(), null);
        works = mergeById(works, impWorks, new Set(), null);
        financings = mergeById(financings, impFin, new Set(), null);

        changeCounter++;
        setDirty(true);
        saveLocalStateOnly();
        renderAll();
        triggerSyncPush();
        showToast('📤 Backup ripristinato con successo!');
        closeModal(elements.modalSync);
      } catch (err) {
        showToast('❌ Errore nella lettura del file di backup');
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  }

  // --- PWA LOGIC ---
  function setupPWA() {
    if ('serviceWorker' in navigator) {
      window.addEventListener('load', () => {
        navigator.serviceWorker.register('./sw.js?v=7.0', { updateViaCache: 'none' }).then((reg) => {
          reg.update(); // Forza l'aggiornamento immediato del service worker
        }).catch(() => {});
      });
    }

    window.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      deferredInstallPrompt = e;
      elements.btnInstallHeader.style.display = 'inline-flex';
      elements.pwaInstallBanner.style.display = 'flex';
    });

    const triggerInstall = async () => {
      if (deferredInstallPrompt) {
        deferredInstallPrompt.prompt();
        const { outcome } = await deferredInstallPrompt.userChoice;
        if (outcome === 'accepted') {
          showToast('🎉 App installata sulla home!');
          elements.pwaInstallBanner.style.display = 'none';
          elements.btnInstallHeader.style.display = 'none';
        }
        deferredInstallPrompt = null;
      } else {
        const isIos = /iphone|ipad|ipod/.test(navigator.userAgent.toLowerCase());
        if (isIos) {
          openModal(elements.modalSync);
          elements.iosHelper.style.display = 'block';
        } else {
          showToast('💡 Clicca sui 3 puntini del browser > "Installa applicazione"');
        }
      }
    };

    elements.btnInstallHeader.addEventListener('click', triggerInstall);
    elements.btnPwaInstall.addEventListener('click', triggerInstall);
    elements.btnPwaDismiss.addEventListener('click', () => {
      elements.pwaInstallBanner.style.display = 'none';
    });

    const isIos = /iphone|ipad|ipod/.test(navigator.userAgent.toLowerCase());
    const isStandalone = window.navigator.standalone === true || window.matchMedia('(display-mode: standalone)').matches;
    if (isIos && !isStandalone) {
      elements.iosHelper.style.display = 'block';
      elements.btnInstallHeader.style.display = 'inline-flex';
    }
  }

  // --- HELPERS ---
  function parsePrice(val) {
    if (val === null || val === undefined || val === '') return 0;
    if (typeof val === 'number') return isNaN(val) ? 0 : Math.round(val * 100) / 100;
    const str = String(val).trim().replace(',', '.');
    const n = parseFloat(str);
    return isNaN(n) ? 0 : Math.round(n * 100) / 100;
  }

  function formatCurrency(n) {
    if (isNaN(n) || n === 0 || n === null || n === undefined) return '0 €';
    const num = Number(n);
    const hasDecimals = (num % 1 !== 0);
    return num.toLocaleString('it-IT', {
      minimumFractionDigits: hasDecimals ? 2 : 0,
      maximumFractionDigits: 2
    }) + ' €';
  }

  function getRoomBadgeClass(r) {
    const s = (r || '').toLowerCase();
    if (s.includes('compravendita')) return 'tag-room-compravendita';
    if (s.includes('salone')) return 'tag-room-salone';
    if (s.includes('cucina')) return 'tag-room-cucina';
    if (s.includes('bagno')) return 'tag-room-bagno';
    if (s.includes('camera')) return 'tag-room-camera';
    if (s.includes('corridoio')) return 'tag-room-corridoio';
    if (s.includes('terrazzo')) return 'tag-room-terrazzo';
    return 'tag-room-altro';
  }

  function getRoomLabel(r) {
    const s = (r || '').toLowerCase();
    if (s === 'compravendita') return '🏛️ Compravendita';
    if (s === 'salone') return '🛋️ Salone';
    if (s === 'cucina') return '🍳 Cucina';
    if (s === 'bagno') return '🚿 Bagno';
    if (s === 'camera') return '🛏️ Camera';
    if (s === 'corridoio') return '🚪 Corridoio';
    if (s === 'terrazzo') return '🪴 Terrazzo';
    if (s === 'altro') return '📦 Altro';
    return r ? '🏠 ' + r : '🏠 Casa';
  }

  function getPriorityClass(p) {
    if (p === 'Alta') return 'tag-priority-alta';
    if (p === 'Bassa') return 'tag-priority-bassa';
    return 'tag-priority-media';
  }

  function getColorStyle(c) {
    const s = (c || '').toLowerCase();
    if (s.includes('bianco')) return '#ffffff';
    if (s.includes('nero')) return '#18181b';
    if (s.includes('grigio') || s.includes('antracite')) return '#475569';
    if (s.includes('rovere') || s.includes('legno') || s.includes('marrone')) return '#b45309';
    if (s.includes('cromo') || s.includes('argento')) return '#cbd5e1';
    if (s.includes('oro')) return '#f59e0b';
    return '#94a3b8';
  }

  function escapeHtml(str) {
    if (!str) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  }

  function showToast(msg) {
    const toast = document.createElement('div');
    toast.className = 'toast';
    toast.textContent = msg;
    elements.toastContainer.appendChild(toast);
    setTimeout(() => toast.remove(), 3200);
  }

  init();
})();
