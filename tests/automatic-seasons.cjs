const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

let now;
class HostDate extends Date {
    constructor(...args) { super(...(args.length ? args : [now])); }
}
const env = {
    Date:HostDate, module:{},
    require:() => ({ Plugin:class {}, PluginSettingTab:class {} })
};
vm.createContext(env);
vm.runInContext(fs.readFileSync("main.js","utf8") + "\nthis.localSeason=localSeason;",env);

async function start(saved, motionApi) {
    let ready, preferences;
    const timers = new Map(), listeners = new Map(), rendered = [];
    const win = {
        DeviceMotionEvent: motionApi,
        setTimeout(fn,delay) {
            const id = Symbol();
            timers.set(id,{fn,delay});
            return id;
        },
        clearTimeout(id) { timers.delete(id); }
    };
    const doc = { defaultView:win, hidden:false };
    const plugin = new env.module.exports();
    Object.assign(plugin,{
        app:{ workspace:{containerEl:{ownerDocument:doc},onLayoutReady(callback){ready=callback;}} },
        addSettingTab() {},
        registerDomEvent(target,type,fn) { listeners.set(type,fn); },
        loadData:async () => saved,
        saveData:async data => { preferences=data; },
        renderEffect() { rendered.push(this.mode); }
    });
    await plugin.onload();
    return { plugin, timers, listeners, rendered, ready, saved:() => preferences };
}

(async () => {
    const boundaries = [
        [2,"snow","rain"], [5,"rain","summer"], [8,"summer","leaves"], [11,"leaves","snow"]
    ];
    for (const [month,before,after] of boundaries) {
        now = +new Date(2026,month,1,0,0,0,0)-1;
        const session = await start(null);
        assert.equal(session.plugin.mode,before);
        session.ready();
        assert.deepEqual(session.rendered,[before]);
        const [{fn,delay}] = session.timers.values();
        assert.equal(delay,1);
        now++;
        fn();
        assert.deepEqual(session.rendered,[before,after]);
        assert.equal(session.timers.size,1);
        await session.plugin.savePreferences({frameRate:30});
        assert.equal(session.saved().mode,"auto","saving other settings preserves automatic selection");
        session.plugin.onunload();
        assert.equal(session.timers.size,0);
        fn();
        assert.deepEqual(session.rendered,[before,after]);
    }

    now=+new Date(2028,1,29,21);
    const automatic=await start({mode:"auto"});
    automatic.ready();
    assert.deepEqual(automatic.rendered,["snow"]);
    now=+new Date(2028,6,10,12);
    automatic.listeners.get("focus")();
    assert.deepEqual(automatic.rendered,["snow","summer"],"focus catches up after sleep");
    automatic.listeners.get("visibilitychange")();
    assert.deepEqual(automatic.rendered,["snow","summer"],"same-season refresh leaves the scene running");
    automatic.plugin.seasonPreference="off";
    automatic.plugin.updateSeason();
    assert.equal(automatic.timers.size,0,"off cancels automatic changes");
    assert.equal(automatic.plugin.mode,"off");

    const manual=await start({mode:"leaves"});
    manual.ready();
    assert.deepEqual(manual.rendered,["leaves"]);
    assert.equal(manual.timers.size,0,"existing manual selections stay manual");
    let motionRequests = 0;
    const motionApi = { requestPermission() {
        motionRequests++;
        return Promise.resolve("granted");
    } };
    const defaultGravity = await start({mode:"snow"}, motionApi);
    defaultGravity.ready();
    const tap = defaultGravity.listeners.get("click");
    tap({isTrusted:false});
    assert.equal(motionRequests,0);
    const access = tap({isTrusted:true});
    assert.equal(motionRequests,1,"default gravity requests access during the tap");
    assert.equal(await access,true);
    tap({isTrusted:true});
    assert.equal(motionRequests,1,"later taps keep the granted access");
    const disabledGravity = await start({mode:"snow",weatherProfiles:{snow:{gravity:false}}}, motionApi);
    disabledGravity.ready();
    disabledGravity.listeners.get("click")({isTrusted:true});
    assert.equal(motionRequests,1,"disabled gravity does not request access");
    console.log("Automatic seasons, wake, cleanup, and default gravity permission passed");
})().catch(error=>{console.error(error);process.exitCode=1;});
