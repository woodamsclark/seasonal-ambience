// Flight accepts sampled numerical inputs and never reads DOM or paints.
const leafColors = ["#b7462d", "#d4a13b", "#ce702e"];

function wrapSceneOffset(value, span) {
    return ((value + 32) % span + span) % span - 32;
}

function orderedWeatherParticles(particles,mode,width,height,gravity){
    const prefix=mode==="rain"?"rain":"air";
    return particles.map((particle,index)=>({particle,index,depth:
        (particle[`${prefix}X`]??(particle.start??0)*width)*gravity.x+
        (particle[`${prefix}Y`]??(particle.progress??0)*height)*gravity.y
    })).sort((a,b)=>b.depth-a.depth||a.index-b.index);
}


function createWeatherParticle(mode,effect,progress=0,random=Math.random){
    const between=(min,max)=>min+random()*(max-min);
    const duration=between(...effect.seconds);
    return {
        progress,
        start: between(0, mode === "rain" ? 1.08 : 1),
        drift: between(-65, 65),
        // Some of the weather falls behind the bar and reaches the floor.
        behindNav: random() < (mode === "rain" ? 0.65 : 0.78),
        size: between(...effect.size),
        duration,
        opacity: between(0.3, 0.78),
        color: leafColors[Math.floor(random() * leafColors.length)],
        curled: mode === "leaves" && random() < 0.35
    };
}

function advanceRainFlight(p,seconds,width,height,camera,g={x:0,y:1},random=Math.random){
    if (p.rainX === undefined) {
        if (p.progress) { p.rainX = random() * width; p.rainY = random() * height; }
        else if (random() * (Math.abs(g.y) * width + Math.abs(g.x) * height) < Math.abs(g.y) * width) {
            p.rainX = random() * width; p.rainY = g.y >= 0 ? 0 : height;
        } else { p.rainX = g.x >= 0 ? 0 : width; p.rainY = random() * height; }
    }
    const x0 = ((p.rainX + camera.x) % width + width) % width;
    const y0 = ((p.rainY + camera.y) % height + height) % height;
    // Only wrap during a camera pan; ordinary rain starts on its upstream edge.
    const oldX = camera.x && p.rainX >= 0 && p.rainX <= width ? x0 : p.rainX + camera.x;
    const oldY = camera.y && p.rainY >= 0 && p.rainY <= height ? y0 : p.rainY + camera.y;
    const speed = (height + 32) / p.duration;
    p.vx = g.x * speed; p.vy = g.y * speed;
    p.rainX = oldX + p.vx * seconds; p.rainY = oldY + p.vy * seconds;
    const reach = p.size / 2;
    return {oldX,oldY,reach};
}

function advanceSolidFlight(p,seconds,width,height,camera,g,mode,movingSupport=false,random=Math.random){
    if(p.airX===undefined){
        if(p.progress){
            p.airX=p.start*width+p.drift*(mode==="snow"?p.progress:Math.sin(p.progress*7.5));
            p.airY=p.progress*(height+32)-24;
        }else if(random()*(Math.abs(g.y)*width+Math.abs(g.x)*height)<Math.abs(g.y)*width){p.airX=random()*width;p.airY=g.y>=0?0:height;}
        else{p.airX=g.x>=0?0:width;p.airY=random()*height;}
    }
    const airX=p.airX,airY=p.airY;
    let x0=airX+camera.x,y0=airY+camera.y;
    if(camera.x&&p.airX>=0&&p.airX<=width&&(x0<0||x0>width))x0=((x0%width)+width)%width;
    if(camera.y&&p.airY>=0&&p.airY<=height&&(y0<0||y0>height-32))y0=wrapSceneOffset(y0,height);
    const previousAir=movingSupport&&x0===airX+camera.x&&y0===airY+camera.y
        ? {x:airX,y:airY}:undefined;
    p.progress+=seconds/p.duration;
    const speed=(height+32)/p.duration;
    const flutter=mode==="snow"?p.drift/p.duration:p.drift*7.5*Math.cos(p.progress*7.5)/p.duration;
    p.vx=g.x*speed+g.y*flutter;p.vy=g.y*speed-g.x*flutter;
    p.airX=x0+p.vx*seconds;p.airY=y0+p.vy*seconds;
    p.angle=p.progress*7.7;p.turn=Math.cos(p.progress*6.6);
    const reach = mode === "leaves" ? leafReach(p) : p.size / 2;
    return {x0,y0,reach,previousAir};
}

function advanceReleasedFlight(item,seconds,g,mode){
    const oldX = item.x, oldY = item.y;
    item.vx += g.x * 620 * seconds;
    item.vy += g.y * 620 * seconds;
    item.x += item.vx * seconds;
    item.y += item.vy * seconds;
    const reach = mode === "rain" ? 2 : mode === "snow" ? 1 : leafReach(item.grain);
    return {oldX,oldY,reach};
}

function rotateWeatherFlight(particles,released,mode,rotation){
    for (const item of released) {
        const point = rotation.point(item), velocity = rotation.vector({ x: item.vx ?? 0, y: item.vy ?? 0 });
        Object.assign(item, point, { vx: velocity.x, vy: velocity.y });
    }
    for (const p of particles) {
        const key=mode==="rain"?"rain":"air";
        if (p[`${key}X`] !== undefined) {
            const point = rotation.point({ x: p[`${key}X`], y: p[`${key}Y`] });
            p[`${key}X`] = point.x; p[`${key}Y`] = point.y;
        }
        const velocity = rotation.vector({ x: p.vx ?? 0, y: p.vy ?? 0 });
        p.vx = velocity.x; p.vy = velocity.y;
    }
}
