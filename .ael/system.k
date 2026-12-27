import ael
import ael.impl
import ael.ref

# Architecture boundaries for turbol, checked by the Specify gate (`Formal: ael .ael` and
# .ael/control.json). AEL parses the TypeScript and Python sources; the Scala backend, Vue single-file
# components and shell scripts are outside its languages and carry the reviewed waiver in
# formal/specify.json. The forbidden dependencies were proposed on 2026-12-27 from the import graph as
# it stood: each held with zero crossing imports. They are a floor, not the whole design.

ael.Decision("data_layers_stay_below_ui") {
    title = "Data and flight logic stay below the UI"
    statement = "The API clients, the offline flight engine and the shared utilities never depend on the map and 3D rendering code, the router or the build tooling."
    rationale = "offline-flight works out a flight on the phone from its Flight Pack with the same code the pages use, and the service worker and workers load it without a page: a dependency back up into rendering or routing would pull deck.gl and Leaflet into code that must run without them."
    rejected_alternatives = {
        helpers_in_components = "Keeping geometry helpers next to the components that draw them would make the flight engine import rendering code."
    }
    governs = [ref.component("frontend_api"), ref.component("frontend_fly"), ref.component("frontend_util")]
}

ael.Decision("utilities_are_leaves") {
    title = "Utilities are leaves"
    statement = "Shared utilities depend on no API client and no flight logic."
    rationale = "Every layer uses them, so an upward import would turn the frontend into one cycle."
    rejected_alternatives = {
        util_calls_api = "A utility that fetches would hide network access in code callers treat as pure."
    }
    governs = [ref.component("frontend_util")]
}

ael.Decision("api_does_not_fly") {
    title = "API clients don't depend on the flight engine"
    statement = "The API clients never depend on the offline flight engine."
    rationale = "The flight engine is built on the API types and clients; the reverse edge would make a cycle and let the live pages load the offline database code."
    rejected_alternatives = {
        api_reads_packs = "Reading downloaded packs from the API layer would couple every page to IndexedDB."
    }
    governs = [ref.component("frontend_api")]
}

ael.Decision("research_model_is_offline") {
    title = "The severity research model is offline"
    statement = "The PIREP severity model depends on neither the NOAA fetch and decode code nor the Modal job entrypoints."
    rationale = "categories pirep-severity-research-model: the model trains and scores on stored samples only, so its tests run offline and production classification stays unchanged."
    rejected_alternatives = {
        model_fetches_samples = "Letting the model fetch its own samples would make every test and research run depend on NOMADS and Modal."
    }
    governs = [ref.component("severity_model")]
}

ael.Decision("pipeline_independent_of_tooling") {
    title = "The data pipeline is independent of local and repository tooling"
    statement = "The NOAA data pipeline does not depend on the Modal job entrypoints, the local Kubernetes tooling or the repository scripts."
    rationale = "The pipeline modules are the reference the backend decoder is tested against, so they must import and run on their own."
    rejected_alternatives = {
        shared_utils = "Sharing helpers with deployment/local would make the reference decoder depend on kubectl tooling."
    }
    governs = [ref.component("noaa_pipeline")]
}

# ---------------------------------------------------------------- frontend (TypeScript)

ael.Component("frontend_api") {
    title = "API clients"
    statement = "Typed clients for the backend's HTTP API, the traffic worker and the shared turbulence types and category palette."
    forbids = [
        ael.Forbid(ref.component("frontend_render")) { per = [ref.decision("data_layers_stay_below_ui")] },
        ael.Forbid(ref.component("frontend_shell")) { per = [ref.decision("data_layers_stay_below_ui")] },
        ael.Forbid(ref.component("frontend_build")) { per = [ref.decision("data_layers_stay_below_ui")] },
        ael.Forbid(ref.component("frontend_fly")) { per = [ref.decision("api_does_not_fly")] },
    ]
}
impl.Bind(ref.component("frontend_api")) { owns = [impl.glob("frontend/src/api/**")] }

ael.Component("frontend_fly") {
    title = "Offline flight engine"
    statement = "Downloads Flight Packs, stores them and works out a flight's turbulence and position on the phone."
    forbids = [
        ael.Forbid(ref.component("frontend_render")) { per = [ref.decision("data_layers_stay_below_ui")] },
        ael.Forbid(ref.component("frontend_shell")) { per = [ref.decision("data_layers_stay_below_ui")] },
        ael.Forbid(ref.component("frontend_build")) { per = [ref.decision("data_layers_stay_below_ui")] },
    ]
}
impl.Bind(ref.component("frontend_fly")) { owns = [impl.glob("frontend/src/fly/**")] }

ael.Component("frontend_util") {
    title = "Shared utilities"
    statement = "Pure helpers and composables: geometry, maths, strings, keyboard panning, wheel zoom, polling and page activity."
    forbids = [
        ael.Forbid(ref.component("frontend_render")) { per = [ref.decision("data_layers_stay_below_ui")] },
        ael.Forbid(ref.component("frontend_shell")) { per = [ref.decision("data_layers_stay_below_ui")] },
        ael.Forbid(ref.component("frontend_build")) { per = [ref.decision("data_layers_stay_below_ui")] },
        ael.Forbid(ref.component("frontend_api")) { per = [ref.decision("utilities_are_leaves")] },
        ael.Forbid(ref.component("frontend_fly")) { per = [ref.decision("utilities_are_leaves")] },
    ]
}
impl.Bind(ref.component("frontend_util")) {
    owns = [impl.glob("frontend/src/util/**"), impl.glob("frontend/src/objects/**"), impl.glob("frontend/src/stores/**")]
}

ael.Component("frontend_render") {
    title = "Map and 3D rendering"
    statement = "Base map, tile colours, plane icons, route blocks, corridors and the 3D volume scene and its worker."
    forbids = [
        ael.Forbid(ref.component("frontend_build")) { per = [ref.decision("data_layers_stay_below_ui")] },
    ]
}
impl.Bind(ref.component("frontend_render")) { owns = [impl.glob("frontend/src/components/**")] }

ael.Component("frontend_shell") {
    title = "App shell"
    statement = "Entry point, router, navigation routes and the service worker."
}
impl.Bind(ref.component("frontend_shell")) {
    owns = [impl.glob("frontend/src/main.ts"), impl.glob("frontend/src/sw.ts"), impl.glob("frontend/src/router/**"), impl.glob("frontend/src/views/**"), impl.glob("frontend/src/__tests__/**"), impl.glob("frontend/env.d.ts")]
}

ael.Component("frontend_build") {
    title = "Frontend build tooling"
    statement = "Vite and ESLint configuration and the build-time plugins that write the app shell, icon subset and route preloads."
}
impl.Bind(ref.component("frontend_build")) {
    owns = [impl.glob("frontend/build/**"), impl.glob("frontend/vite.config.ts"), impl.glob("frontend/eslint.config.ts")]
}

# ---------------------------------------------------------------- data pipeline and tooling (Python)

ael.Component("severity_model") {
    title = "PIREP severity research model"
    statement = "Trains and evaluates the PIREP-calibrated severity model on stored samples and exports the EDR lookup table."
    forbids = [
        ael.Forbid(ref.component("noaa_pipeline")) { per = [ref.decision("research_model_is_offline")] },
        ael.Forbid(ref.component("modal_jobs")) { per = [ref.decision("research_model_is_offline")] },
    ]
}
impl.Bind(ref.component("severity_model")) { owns = [impl.glob("data-pipeline/severity_model.py")] }

ael.Component("noaa_pipeline") {
    title = "NOAA data pipeline"
    statement = "Fetches and decodes GTGN, GTG, GFS and WAFS, samples routes, plots and collects PIREP calibration samples."
    forbids = [
        ael.Forbid(ref.component("modal_jobs")) { per = [ref.decision("pipeline_independent_of_tooling")] },
        ael.Forbid(ref.component("local_tooling")) { per = [ref.decision("pipeline_independent_of_tooling")] },
        ael.Forbid(ref.component("repo_tooling")) { per = [ref.decision("pipeline_independent_of_tooling")] },
    ]
}
impl.Bind(ref.component("noaa_pipeline")) {
    owns = [impl.glob("data-pipeline/calibrate.py"), impl.glob("data-pipeline/fetch.py"), impl.glob("data-pipeline/fetch_gtg.py"), impl.glob("data-pipeline/gfs_turbulence.py"), impl.glob("data-pipeline/gtgn_common.py"), impl.glob("data-pipeline/inspect_gtg.py"), impl.glob("data-pipeline/inspect_gtgn.py"), impl.glob("data-pipeline/plot.py"), impl.glob("data-pipeline/plot_forecast.py"), impl.glob("data-pipeline/route.py"), impl.glob("data-pipeline/route_forecast.py"), impl.glob("data-pipeline/wafs_blend.py")]
}

ael.Component("modal_jobs") {
    title = "Modal jobs"
    statement = "The scheduled calibration-sample collector and the severity-model training job on Modal."
}
impl.Bind(ref.component("modal_jobs")) { owns = [impl.glob("data-pipeline/modal_collect.py"), impl.glob("data-pipeline/modal_train.py")] }

ael.Component("local_tooling") {
    title = "Local Kubernetes tooling"
    statement = "Sets up a local development cluster and its tools."
}
impl.Bind(ref.component("local_tooling")) { owns = [impl.glob("deployment/local/**")] }

ael.Component("repo_tooling") {
    title = "Repository scripts"
    statement = "Flight-data and GTG download prototypes and the test-report merger."
}
impl.Bind(ref.component("repo_tooling")) {
    owns = [impl.glob("scripts/**"), impl.glob("grib/**")]
}
