<!-- docs/core-concepts/template-expressions.md -->
<resource name="users">
  return fetch('/api/users').then((res) => res.json());
</resource>

<action name="onMount">
  this._timer = setInterval(() => this.state.count++, 1000);
  window.addEventListener('resize', this.onResize);
</action>
<state rawBio="<strong>Software Engineer</strong> &amp; Open Source Contributor" isActive="true" isSubmitting="true" />
<computed name="label" value="count ? 'some' : 'none'" />

<div class="user-bio">
  {{{ state.rawBio }}}
</div>
<button disabled="{{ state.isSubmitting }}">Submit</button>
<div data-ax-class="{ active: state.isActive, inactive: !state.isActive }"></div>
<form @submit.prevent="save()">
  <button type="submit">Save</button>
</form>
<ul>
  <@for item in state.items key="item.id">
    <li>{{ item.name }}</li>
  </@for>
</ul>

<p data-ax-show="state.items.length === 0">No items yet.</p>
