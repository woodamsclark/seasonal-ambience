function drawReleasedWeather(ctx,item,mode,gravity) {
    if (mode === "rain") {
        drawWeatherParticle(ctx,{size:4,opacity:.66},item.x,item.y,mode,gravity);
    } else if (mode === "snow") {
        ctx.fillStyle = "rgba(239, 247, 255, 0.8)";
        ctx.fillRect(item.x - 1, item.y - 1, 2, 2);
    } else {
        const { size, angle, color } = item.grain;
        if (item.grain.dust) { ctx.fillStyle = color; ctx.fillRect(item.x - 1, item.y - 1, 2, 2); }
        else drawLeaf(ctx, item.x, item.y, size, angle, item.grain.turn, color, item.grain.opacity, item.grain.flatten, item.grain.curled);
    }
}

function drawWeatherParticle(ctx,particle,x,y,mode,gravity) {
    const { size, progress, opacity, color } = particle;
    if (mode === "rain") {
        ctx.strokeStyle = `rgba(158, 196, 230, ${opacity * 0.72})`;
        ctx.lineWidth = 1.25;
        ctx.beginPath();
        const g = gravity ?? { x: 0, y: 1 };
        ctx.moveTo(x - g.x * size / 2, y - g.y * size / 2);
        ctx.lineTo(x + g.x * size / 2, y + g.y * size / 2);
        ctx.stroke();
    } else if (mode === "snow") {
        ctx.fillStyle = `rgba(248, 252, 255, ${opacity})`;
        ctx.beginPath();
        ctx.arc(x, y, size / 2, 0, Math.PI * 2);
        ctx.fill();
    } else {
        drawLeaf(ctx, x, y, size, particle.angle ?? progress * 7.7, particle.turn ?? Math.cos(progress * 6.6), color, opacity, particle.flatten, particle.curled);
    }
}

