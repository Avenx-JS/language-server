import session from '../../global/session.bridge.js';

<state count="0" />

<action name="reset">
    count = 0;
</action>

<action name="notify">
    $emit('notify', { count });
</action>

<action name="remember">
    session.setValue('card');
</action>

<div>
    <@css container />
    <h1 @css title>UserCard Component</h1>
    <p @css text>Current count: {{ count }}</p>
    <p>Session: {{ session.value }}</p>
    <button @css button @click="count++">Increment</button>
    <button @css button @click="reset()">Reset</button>
    <button @css button @click="notify()">Notify Parent</button>
    <button @css button @click="remember()">Remember</button>
</div>
