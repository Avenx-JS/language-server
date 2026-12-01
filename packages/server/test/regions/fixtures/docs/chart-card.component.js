<!-- docs/core-concepts/components.md -->
<action name="onMount">
  // Access root element safely inside onMount
  const rootNode = this.$element; // or this.el
  console.log('Component root tag:', rootNode.tagName);

  // Attach third-party library (e.g. Chart.js, Tippy.js, D3)
  this.chartInstance = new Chart(rootNode.querySelector('.canvas'), { ... });
</action>

<action name="onUnmount">
  if (this.chartInstance) {
    this.chartInstance.destroy();
  }
</action>

<div class="chart-card">
  <canvas class="canvas"></canvas>
</div>
