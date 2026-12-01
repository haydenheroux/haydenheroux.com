+++
title = 'WPILib Commands Framework'
date = '2026-11-30T00:00:00-05:00'
tags = ['Robotics', 'WPILib']
summary = 'State machines all the way down.'
+++

![Robot running the WPILib commands framework](robot.jpg)

Here’s the meat of the V3 Scheduler algorithm. The V2 CommandScheduler is very similar, except it calls a queued Command’s execute once, and waits for it to return, rather than waiting for the Command’s loop body (i.e. execute) to yield.


```java
 *   <li>Poll all registered triggers to queue and cancel commands.
 *   <li>Queue default commands for any mechanisms without a running command. The queued commands
 *       can be superseded by any manual scheduling or commands scheduled by triggers in the next
 *       run.
 *   <li>Start all queued commands. This happens after all triggers are checked in case multiple
 *       commands with conflicting requirements are queued in the same update; the last command to
 *       be queued takes precedence over the rest.
 *   <li>Loop over all running commands, mounting and calling each in turn until they either exit or
 *       call {@link Coroutine#yield()}. Commands run in the order in which they were scheduled.
```

It might be worth mentioning that when you bind a command with controller.a().whileTrue(cmd), you are effectively asking “Hey controller, tell the Scheduler that it needs to queue the Command cmd when the A button is pressed, and cancel it when it isn’t pressed anymore.” If you dig into that code, you’ll find that each CommandXboxController button is a Trigger, which holds a reference to the Scheduler, which allows it to set up the “run this command when this event (boolean becomes true/false) happens.” After the initial setup, the Scheduler handles polling that boolean, which tells the SystemCore to read what buttons are currently pressed by going over the network. Controllers are actually relatively dumb gateways for reading buttons, and the Scheduler and Trigger classes do all of the heavy lifting. You can also set up Triggers outside of CommandXboxController, which is where the priority system becomes useful. (edited)

V2 has a very similar Scheduler to V3. The main difference is in how the Command itself is structured. In V3, the command wraps one anonymous function (aka lambda) that is the command’s body. In V2, there are three different functions for each stage in the command’s lifecycle. First is initialize, which runs when the command is first schedule. Then, there is execute, which runs in a loop while the command is canceled, which happens when another command is scheduled or a condition becomes false. Finally, end runs after that cancellation condition. You can actually translate any V2 command into V3 by imagining:

```java
coro -> {
  initialize();
  while (condition()) {
    execute();
    coro.yield();
  }
  end();
}
```

The point of Command and Mechanism/Subsystem is to guarantee that only one Command is executing on a Mechanism at a time. It’s a hardware locking strategy that prevents competing logic from telling hardware to do multiple things at a time. V2 and V3 accomplish the same thing in basically identical ways. V2 uses the lifecycle methods, V3 uses coroutines (which should be out of scope of what you need to understand to use it).

Then, back to your original question about periodic: I believe that the code we write should primarily be in OpModes and use the primary robotPeriodic for functionality needs to happen no matter what state the robot is in. Probably things like reading sensors, logging, etc. We should make that functionality available through public void functions on the Mechanisms *or* have one class dedicated to calling out to the Mechanisms and accumulating all of the sensor readings into one class.

So v3 kinda gets rid of potential logic errors that could result from bad code?

I would say so, because it makes it very difficult to say “oh let’s just run the motor in Subsystem.periodic and tell it to do two things.”

History lesson:

Teams originally wrote state machines in each subsystem’s periodic. The state machine could only be in one state at a given time, so you would write your “execution” logic in the state handler, and have separate functionality for transitions between states. Sound familiar?

Then, WPILib codified that into the first revision of the Command framework. It used classes and was a pain to write (circa 2022). The second revision took away the need to write classes and allowed creating inline commands using the same scheduler; net-win, but not a fundamental architecture change.

However, some people decided to create state machines and use the Command framework. With this approach, there was confusion (both from code authors and potentially the robot) about what was responsible for setting hardware outputs; was it the state machine in periodic, or the “state machine” of the Command framework?

Hence, V3 took away periodic functions and made it very hard to do things two ways. To allow people to still write state machines, they introduced the state machine sub-framework that is built on top of the new Command framework.

*To prevent people from “unintentionally” writing state machines inside of state machines, they restricted periodic to only code explicitly called from the main periodic. The main periodic is intended to call the Scheduler, which runs the Command state machines.

“Unintentionally” is on the “inside of” rather that “writing state machines.” Most people writing state machines are unaware that the Command architecture is itself a state machine, which can do everything you  would want to do.
