<state count="0" step="1" />

<computed name="double" value="count * 2" />

<action name="reset">
    count = 0;
</action>

<div>
    <@css container />
    <p @css text>Count: {{ count }}, double: {{ double }}</p>
    <button @click="count += step">Increment</button>
    <button @click="reset()">Reset</button>
</div>
