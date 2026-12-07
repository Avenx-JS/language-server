<!--
  Action and resource bodies that do not parse (AVX_LS01), so random edits
  start from, and run through, the syntax check of action bodies.
-->
<state count="0" label="'😀 ready'" items="[]" />

<action name="inc">
  count = ;
</action>

<action name="strict">
  with (this.state) {
    count = 010;
  }
</action>

<action name="unfinished">
  const next = items.map((item) => {
    return { ...item, done: true
  });
</action>

<action name="emoji">
  label = '😀' + ;
</action>

<action name="fine">
  await Promise.resolve();
  return count;
</action>

<resource name="broken">
  fetch('/api/items').then((res) => res.json(
</resource>

<resource name="bare">
  { total: count, label }
</resource>

<div>
  <p>{{ label }}: {{ count }}</p>
  <button @click="inc()">+</button>
  <button @click="strict()">strict</button>
  <button @click="unfinished()">finish</button>
  <button @click="emoji()">emoji</button>
  <button @click="fine()">fine</button>
</div>
