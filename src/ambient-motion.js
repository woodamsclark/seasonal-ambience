// Numerical pollen motion. The host samples scroll and applies the resulting
// offsets to DOM sprites; the delayed impulse and drift are independent.
const pollenAirDamping = 0.9;

// Each scroll sample gives a direct velocity kick after the short air-travel delay.
class PollenAir {
    constructor() { this.queue = []; this.velocity = 0; this.offset = 0; }
    push(delta, now) {
        this.queue.push({ at: now + 120, impulse: -Math.max(-180, Math.min(180, delta)) * 0.12 });
    }
    step(dt, now) {
        while (this.queue.length && this.queue[0].at <= now) {
            this.velocity = Math.max(-48, Math.min(48, this.velocity + this.queue.shift().impulse));
        }
        const decay = Math.exp(-pollenAirDamping * dt);
        this.offset += this.velocity * (1 - decay) / pollenAirDamping;
        this.velocity *= decay;
    }
}


function advancePollenDust(dust,dt,profile,camera,airX,airY,{x,y,width,height},random=Math.random){
    const depth=profile?.motion??1;
    if(camera.reset){dust.cameraX=0;dust.cameraY=0;}
    dust.cameraX=(dust.cameraX??0)+camera.x*depth;
    dust.cameraY=(dust.cameraY??0)+camera.y*depth;
    const damping=Math.exp(-.8*dt),noise=1.8*Math.sqrt(dt);
    dust.vx=dust.vx*damping+(random()-.5)*noise;
    dust.vy=dust.vy*damping+(random()-.5)*noise;
    dust.x+=dust.vx*dt*depth;
    dust.y+=dust.vy*dt*depth;
    const response=dust.response*depth*(profile?.impulse??1);
    const windX=airX*response,windY=airY*response;
    const wrap=(value,span)=>((value+24)%span+span)%span-24;
    return {
        x:wrap(x+dust.x+dust.cameraX+windX+windY*dust.cross,width)-x,
        y:wrap(y+dust.y+dust.cameraY+windY+windX*dust.cross,height)-y
    };
}
