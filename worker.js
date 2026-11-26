// worker.js
import init, { apply_fx_js, apply_rand_fx_js, get_fx_list_js } from './pkg/w4v.js';

async function runWasm() {
    await init();

    self.onmessage = async (event) => {
        const { type, payload } = event.data;

        try {
            let result;
            switch (type) {
                case 'apply_fx':
                    result = apply_fx_js(payload.input_wav, payload.seed, payload.fx);
                    break;
                case 'apply_rand_fx':
                    result = apply_rand_fx_js(payload.input_wav, payload.seed);
                    break;
                case 'get_fx_list':
                    result = get_fx_list_js();
                    break;
                default:
                    throw new Error(`Unknown message type: ${type}`);
            }
            self.postMessage({ type: `${type}_success`, result: result });
        } catch (error) {
            self.postMessage({ type: `${type}_error`, error: error.toString() });
        }
    };

    self.postMessage({ type: 'wasm_ready' });
}

runWasm();
