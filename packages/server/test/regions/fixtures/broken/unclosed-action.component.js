<state count="0" />
<action name="increment">
  if (count < 10) {
    count++;
  }
<action name="reset">
  count = 0;
</action>
<p>{{ count }}</p>
<button @click="increment()">+</button>
