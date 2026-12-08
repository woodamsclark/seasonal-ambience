class WaterRenderer {
    draw(ctx,state) {
        const {x,y}=state.origin;
        if (x||y) { ctx.save(); ctx.translate(x,y); }
        ctx.beginPath();
        for (const polygon of state.polygons) {
            if (!polygon.length) continue;
            polygon.forEach((p,i)=>i?ctx.lineTo(p.x,p.y):ctx.moveTo(p.x,p.y));ctx.closePath();
        }
        ctx.fillStyle="rgba(93, 155, 182, 0.34)";ctx.fill();
        ctx.beginPath();
        for (let i=0;i<state.bins.length;i++) {
            const bin=state.bins[i];
            const edge=state.polygons[i].filter(p=>Math.abs(p.x*state.gravity.x+p.y*state.gravity.y-bin.level)<0.02);
            if(edge.length>=2){ctx.moveTo(edge[0].x,edge[0].y);ctx.lineTo(edge[1].x,edge[1].y);}
        }
        ctx.strokeStyle="rgba(151, 204, 225, 0.38)";ctx.lineWidth=0.8;ctx.stroke();
        if (x||y) ctx.restore();
    }

}
