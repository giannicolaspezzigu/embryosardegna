(function () {
  const app = (window.EmbryoApp = window.EmbryoApp || {});
  const compactLayout = window.matchMedia("(max-width: 1180px), (max-width: 1440px) and (hover: none) and (pointer: coarse)");

  function getViewDefinitions() {
    const refs = app.dom.refs;

    return {
      operational: {
        button: refs.showOperationalViewBtn,
        panel: refs.operationalView,
      },
      management: {
        button: refs.showManagementViewBtn,
        panel: refs.managementView,
      },
      analytics: {
        button: refs.showAnalyticsViewBtn,
        panel: refs.analyticsView,
      },
    };
  }

  function initHeaderScrollBehavior() {
    const header = document.querySelector("header");

    if (!header) {
      return;
    }

    let lastScrollY = window.scrollY;
    let ticking = false;

    function updateHeaderVisibility() {
      const currentScrollY = window.scrollY;
      const scrollingDown = currentScrollY > lastScrollY;

      document.body.classList.toggle("header-hidden", scrollingDown && currentScrollY > 12);
      updateWorkbar();

      lastScrollY = currentScrollY;
      ticking = false;
    }

    window.addEventListener(
      "scroll",
      () => {
        if (!ticking) {
          window.requestAnimationFrame(updateHeaderVisibility);
          ticking = true;
        }
      },
      { passive: true },
    );
    window.addEventListener("resize", updateWorkbar);
    compactLayout.addEventListener("change", updateWorkbar);
    updateWorkbar();
  }

  function updateWorkbar() {
    const body = document.body;
    const compact = app.state.workspace.activeView === "operational" &&
      (compactLayout.matches || !app.dom.refs.visitReference.hidden);
    body.classList.toggle("workbar-mode", compact);
    body.classList.toggle("past-header", compact && document.querySelector("body > header").getBoundingClientRect().bottom <= 0);
  }

  app.navigation = {
    updateWorkbar,

    init() {
      const refs = app.dom.refs;

      refs.showOperationalViewBtn.addEventListener("click", () => {
        this.show("operational");
      });

      refs.showManagementViewBtn.addEventListener("click", () => {
        this.show("management");
      });

      refs.showAnalyticsViewBtn.addEventListener("click", () => {
        this.show("analytics");
      });

      refs.openVisitEntryBtn?.addEventListener("click", () => {
        this.show("operational");
        this.goToVisitEntry();
      });
      refs.tabletWorkbarSync.addEventListener("click", () => refs.syncStatusBtn.click());

      this.show("operational");
      initHeaderScrollBehavior();
    },

    goToVisitEntry() {
      const { visitReference, visitEntryTools } = app.dom.refs;
      const target = visitReference.hidden ? visitEntryTools : visitReference;
      target.focus({ preventScroll: true });
      const anchor = target.getBoundingClientRect().top > visitEntryTools.getBoundingClientRect().top
        ? visitEntryTools
        : target;
      anchor.scrollIntoView({ block: "start" });
    },

    show(viewName) {
      const definitions = getViewDefinitions();
      const nextView = definitions[viewName] ? viewName : "operational";

      Object.keys(definitions).forEach((key) => {
        const definition = definitions[key];
        const isActive = key === nextView;

        definition.button.classList.toggle("active", isActive);
        definition.panel.classList.toggle("active", isActive);
      });

      app.state.workspace.activeView = nextView;
      updateWorkbar();

      if (nextView === "management" && app.managementView && typeof app.managementView.refresh === "function") {
        app.managementView.refresh();
      }

      if (nextView === "analytics" && app.analyticsView && typeof app.analyticsView.refresh === "function") {
        app.analyticsView.refresh();
      }
    },
  };
})();
