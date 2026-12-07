<state count="0" />

<action name="reset">
    count = 0;
</action>

<div>
    <button @click="reset()">{{ count }}</button>
    <p>{{ missing }}</p>
</div>
