<!-- composed from docs/core-concepts/components.md, defer.md, events.md and api-reference/component.md -->
<state currentView="ProfileCard" />
<action name="showProfile"> state.currentView = 'ProfileCard'; </action>
<action name="showSettings"> state.currentView = 'SettingsCard'; </action>

<div>
  <button @click="showProfile()">Profile</button>
  <button @click="showSettings()">Settings</button>
  <Component :is="{{ currentView }}" />
  <input aria-label="Message" @input="state.inputValue = event.target.value" />
  <@if (this.props.items.length === 0)>
    <p>Empty</p>
  <@elseif user.isMember>
    <p>Member</p>
  <@else>
    <@for item="user" in="users" key="user.id">
      <span :[attrName]="value">{{ user.name }}</span>
    </@for>
  </@if>
  <@defer when="state.showDetails">
    <HeavyChart data="{{ state.chartData }}" />
  </@defer>
</div>
